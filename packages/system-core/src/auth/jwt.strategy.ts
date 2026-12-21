/**
 * @file JWT 策略
 *
 * Passport JWT 策略实现，负责从请求头的 Bearer Token 中提取和验证 JWT。
 * 验证通过后，将解码的用户信息注入到请求对象的 user 属性中。
 *
 * 性能说明：用户信息（isAdmin, deptId, nickname, roleIds）在登录/刷新时
 * 已编码进 JWT payload，validate() 直接从 payload 读取。
 * 为支持禁用用户立即失效，仍需每次请求查询一次用户状态（1 次 DB 查询）。
 *
 * 一致性说明：
 * - 用户被禁用：Access Token 最长 15 分钟后过期，期间可通过 PermissionsGuard
 *   的 status 检查或前端主动登出来提前终止会话
 * - 角色变更：刷新令牌时会重新编码最新 roleIds；Access Token 15 分钟过期
 * - 关键操作（如删除用户）应同时清除 refreshTokenHash 使 Refresh Token 失效
 */

import { Injectable, UnauthorizedException, Logger } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import * as crypto from "crypto";
import { CurrentUser } from "@uniplate/server-core";
import { PrismaService } from "@uniplate/server-core";
import { RedisService } from "@uniplate/server-core";
import { RedisDegradedLogger } from "@uniplate/server-core";
import {
  CACHE_TTL,
  REDIS_KEYS,
  withTtlJitter,
} from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import {
  getJwtSecret,
  JWT_ALGORITHM,
  JWT_AUDIENCE,
  JWT_ISSUER,
} from "./jwt-config";
import { extractBearerToken } from "./bearer-token";
import type { HttpRequestLike } from "./http-context";

/** JWT payload 结构 */
interface JwtPayload {
  sub: string; // 使用字符串避免 BigInt 精度丢失
  username: string;
  nickname?: string;
  userType?: string;
  tokenType?: string;
  jti?: string;
  isAdmin?: boolean;
  deptId?: string | null; // 使用字符串避免 BigInt 精度丢失
  roleIds?: string[];
  mustChangePassword?: boolean;
  authVersion?: number;
  iat?: number;
  exp?: number;
}

/**
 * 认证快照读取脚本
 *
 * 把黑名单检查、用户状态版本与状态缓存读取合并为一次 Redis 往返。
 * KEYS[1] 黑名单 key（ARGV[1] 为 "0" 时传占位 key，不读取）
 * KEYS[2] 用户状态版本 key
 * KEYS[3] 用户状态缓存 key
 * ARGV[1] "1" 表示检查黑名单
 * 返回 [blacklisted(0/1), version, raw]；raw 为空字符串表示未命中
 */
export const READ_AUTH_SNAPSHOT_LUA = `
local blacklisted = 0
if ARGV[1] == '1' and redis.call('GET', KEYS[1]) then
  blacklisted = 1
end
local version = redis.call('GET', KEYS[2]) or '0'
local raw = redis.call('GET', KEYS[3]) or ''
return {blacklisted, version, raw}
`;

/**
 * 用户状态缓存回写脚本
 *
 * 仅当版本键仍等于读取快照时的版本才写入，避免失效后把旧状态写回。
 * KEYS[1] 状态缓存 key，KEYS[2] 状态版本 key；
 * ARGV[1] 期望版本，ARGV[2] 缓存 JSON，ARGV[3] TTL（秒）。
 */
export const WRITE_AUTH_SNAPSHOT_LUA = `
local current = redis.call('GET', KEYS[2])
if (current or '0') ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
return 1
`;

/**
 * JWT 认证策略
 *
 * 继承 Passport Strategy，配置：
 * - Token 提取方式：从 Authorization: Bearer <token> 头提取
 * - Token 过期校验：启用
 * - 签名密钥：从环境变量读取
 *
 * 用户信息直接从 JWT payload 读取，并验证用户状态。
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  private readonly logger = new Logger(JwtStrategy.name);
  /** Redis 故障期间的降级日志节流器 */
  private readonly redisLog = new RedisDegradedLogger(this.logger);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), // 从 Bearer Token 提取
      ignoreExpiration: false, // 校验过期时间
      secretOrKey: getJwtSecret(), // 签名密钥
      algorithms: [JWT_ALGORITHM], // 固定算法，防止算法混淆
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      passReqToCallback: true, // 启用 req 传入 validate，用于黑名单校验
    });
  }

  /**
   * JWT 验证通过后的回调
   *
   * 从 JWT payload 读取用户信息，并验证用户是否被禁用。
   * 被禁用用户的 Token 将被拒绝访问。
   *
   * @param payload - JWT 解码后的 payload
   * @returns 注入到 request.user 的用户对象
   */
  async validate(
    req: HttpRequestLike,
    payload: JwtPayload,
  ): Promise<CurrentUser> {
    if (!payload.sub) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_TOKEN_INVALID, message: "无效的令牌" });
    }

    // Refresh Token 必须携带 jti；显式声明为 refresh 的 Token 同样拒绝。
    // 兼容升级前已签发、无 tokenType 的 Access Token（仅存的 15 分钟窗口）。
    if (payload.jti || (payload.tokenType && payload.tokenType !== "access")) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_TOKEN_INVALID, message: "无效的令牌" });
    }

    // 用户认证状态使用 30 秒短缓存；密码重置/状态变更时主动失效。
    // mustChangePassword 必须以数据库为准，避免旧 Access Token 绕过强制改密。
    // 版本号用于阻止「查库后、失效前」的旧状态回写（与权限缓存同构）。
    const statusKey = `${REDIS_KEYS.USER_STATUS}${payload.sub}`;
    const statusVersionKey = `${REDIS_KEYS.USER_STATUS_VERSION}${payload.sub}`;

    // 黑名单、状态版本与状态缓存互不依赖，合并为一次 Lua 往返。
    // 没有 token 时（Passport 正常不会走到）用状态 key 占位且不检查黑名单。
    const token = extractBearerToken(req);
    let blacklistKey = statusKey;
    let checkBlacklist = "0";
    if (token) {
      const tokenHash = crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
      blacklistKey = `${REDIS_KEYS.AUTH_BLACKLIST}${tokenHash}`;
      checkBlacklist = "1";
    }

    let authState: {
      status: number;
      mustChangePassword: boolean;
      authVersion: number;
      isAdmin: boolean;
    } | null = null;
    let statusVersion: string | null = null;

    try {
      const [blacklisted, version, raw] = await this.redis.evalLua<
        [number, string, string]
      >(
        READ_AUTH_SNAPSHOT_LUA,
        [blacklistKey, statusVersionKey, statusKey],
        [checkBlacklist],
      );
      this.redisLog.success();
      if (Number(blacklisted) === 1) {
        throw new UnauthorizedException({
          code: ERROR_CODES.AUTH_TOKEN_INVALID,
          message: "令牌已失效",
        });
      }
      statusVersion = version ?? "0";
      if (raw) {
        const parsed = JSON.parse(raw) as {
          status?: number;
          mustChangePassword?: boolean;
          authVersion?: number;
          isAdmin?: boolean;
          v?: string;
        };
        // 版本不一致视为未命中，避免旧 authVersion 在失效后继续生效
        if (typeof parsed?.status === "number" && parsed.v === statusVersion) {
          authState = {
            status: parsed.status,
            mustChangePassword: parsed.mustChangePassword ?? false,
            authVersion: parsed.authVersion ?? 0,
            isAdmin: parsed.isAdmin ?? false,
          };
        }
        // 兼容旧版本缓存的纯数字值：视为未命中，重新查库
      }
    } catch (error) {
      // 如果是 UnauthorizedException 则直接抛出
      if (error instanceof UnauthorizedException) throw error;
      // Redis 不可用或缓存格式异常时回退数据库，且跳过回写。
      // 黑名单检查同时跳过（Access Token 仅 15 分钟有效期，自然过期即可）；
      // 日志由节流器合并，避免故障期间每个请求刷屏。
      statusVersion = null;
      this.redisLog.failure(
        "Redis 不可用，JWT 黑名单检查跳过且用户状态回退数据库（Access Token 将在 15 分钟内自然过期）",
        error,
      );
    }

    if (!authState) {
      const user = await this.prisma.sysUser.findFirst({
        where: { userId: BigInt(payload.sub) },
        select: {
          status: true,
          mustChangePassword: true,
          authVersion: true,
          isAdmin: true,
        },
      });
      // 用户不存在也缓存 0，避免无效 Token 反复打库
      authState = {
        status: user ? user.status : 0,
        mustChangePassword: user?.mustChangePassword ?? false,
        authVersion: user?.authVersion ?? 0,
        isAdmin: user?.isAdmin ?? false,
      };
      if (statusVersion !== null) {
        try {
          await this.redis.evalLua(
            WRITE_AUTH_SNAPSHOT_LUA,
            [statusKey, statusVersionKey],
            [
              statusVersion,
              JSON.stringify({ ...authState, v: statusVersion }),
              String(withTtlJitter(CACHE_TTL.USER_STATUS)),
            ],
          );
          this.redisLog.success();
        } catch (error) {
          // 缓存写入失败不影响认证结果
          this.redisLog.failure("Redis 用户状态缓存回写失败", error);
        }
      }
    }

    if (authState.status !== 1) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_ACCOUNT_DISABLED, message: "用户已禁用或不存在" });
    }

    // 改密/停用会递增 authVersion，旧 Access Token 立即失效
    if ((payload.authVersion ?? 0) !== authState.authVersion) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_SESSION_REVOKED, message: "登录状态已失效，请重新登录" });
    }

    return {
      id: payload.sub, // 保持字符串，避免 BigInt 精度丢失
      username: payload.username,
      nickname: payload.nickname || "",
      userType: payload.userType || "admin",
      isAdmin: authState.isAdmin,
      deptId: payload.deptId ?? null, // 保持字符串，避免 BigInt 精度丢失
      roleIds: (payload.roleIds ?? []).map(String),
      status: authState.status, // 从缓存或数据库获取的最新状态
      mustChangePassword: authState.mustChangePassword,
    };
  }
}

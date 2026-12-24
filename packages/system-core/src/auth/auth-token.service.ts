/**
 * @file 认证令牌服务
 *
 * 负责 JWT 双令牌的生成、存储和验证。
 * 将令牌生命周期管理从 AuthService 剥离，使其专注于编排。
 *
 * 职责边界（遵循单一职责原则）：
 * - AuthTokenService：JWT 签发、验证、Refresh Token 哈希存储
 * - AuthTokenBlacklistService：登出令牌黑名单管理
 * - AuthTokenRotationService：Refresh Token Rotation 检测
 *
 * 功能：
 * - Access Token 签发（15分钟有效期，含用户基本信息）
 * - Refresh Token 签发（7天有效期，HMAC-SHA256 哈希存储）
 * - Refresh Token 条件更新（防并发竞态）
 */

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Injectable, InternalServerErrorException, UnauthorizedException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcryptjs";
import { PrismaService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import {
  ACCESS_TOKEN_EXPIRES_IN,
  SESSION_ABSOLUTE_TTL,
} from "./auth.constants";

/** 用户信息接口，用于类型安全的 token 生成 */
export interface UserInfo {
  userId: bigint;
  username: string;
  nickname: string;
  isAdmin: boolean;
  deptId: bigint | null;
  status: number;
  roleIds: string[];
  mustChangePassword?: boolean;
  authVersion?: number;
}

/**
 * 认证令牌服务
 *
 * 纯数据操作服务，不包含业务流程编排。
 */
@Injectable()
export class AuthTokenService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  // ===================================================================
  // JWT 令牌生成
  // ===================================================================

  /**
   * 生成 Access Token 和 Refresh Token 双令牌
   *
   * 将用户基本信息编码进 JWT payload，使 JwtStrategy.validate()
   * 无需查询数据库即可获取用户信息，将每次认证请求的 DB 查询从 2 次降为 0 次。
   *
   * @param user - 用户信息对象（含 roleIds）
   * @param sessionStart - 会话起始时间（秒）；刷新时沿用首次登录值
   * @param sessionFamily - 会话 family 标识；同一登录会话的历次轮换保持不变
   * @returns 包含 accessToken 和 refreshToken 的对象
   */
  generateTokens(
    user: UserInfo,
    sessionStart = Math.floor(Date.now() / 1000),
    sessionFamily: string = randomUUID(),
  ): Promise<{
    accessToken: string;
    refreshToken: string;
    refreshJti: string;
  }> {
    const payload = {
      sub: user.userId.toString(), // 使用字符串避免 BigInt 精度丢失
      username: user.username,
      userType: "admin",
      tokenType: "access",
      isAdmin: user.isAdmin || false,
      nickname: user.nickname,
      deptId: user.deptId ? user.deptId.toString() : null, // 使用字符串避免 BigInt 精度丢失
      roleIds: user.roleIds || [],
      mustChangePassword: user.mustChangePassword ?? false,
      authVersion: user.authVersion ?? 0,
    };
    const accessToken = this.jwtService.sign(payload, {
      expiresIn: ACCESS_TOKEN_EXPIRES_IN,
    });
    // Refresh Token 只需 sub（用户ID）+ jti（会话标识）+ tokenType；
    // jti 用于隔离同一用户的不同会话，tokenType 防止 Refresh Token 被当作 Access Token 使用。
    // fam 标识同一次登录的 token family：轮换时保持不变，新登录生成新值，
    // 用于复用检测时区分「当前会话被重放」与「已被新登录取代的旧会话重放」。
    const refreshJti = randomUUID();
    const refreshToken = this.jwtService.sign(
      {
        sub: payload.sub,
        jti: refreshJti,
        tokenType: "refresh",
        sessionStart,
        fam: sessionFamily,
      },
      { expiresIn: "7d" },
    );
    return Promise.resolve({ accessToken, refreshToken, refreshJti });
  }

  /**
   * 验证 Refresh Token 的 JWT 签名并解码 payload
   *
   * @param token - 原始 Refresh Token
   * @returns JWT payload（含 sub、jti、iat 等字段）
   * @throws UnauthorizedException Token 无效或已过期
   */
  verifyRefreshToken(token: string): {
    sub: string;
    jti?: string;
    tokenType?: string;
    sessionStart?: number;
    fam?: string;
    iat?: number;
  } {
    try {
      const payload = this.jwtService.verify<{
        sub?: string;
        jti?: string;
        tokenType?: string;
        sessionStart?: number;
        fam?: string;
        iat?: number;
      }>(token);
      // 白名单：只接受显式签发的 refresh 令牌，且必须带 jti
      if (!payload.sub || payload.tokenType !== "refresh" || !payload.jti) {
        throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "刷新令牌无效或已过期" });
      }

      // 绝对会话上限：即使持续刷新，也不允许超过 SESSION_ABSOLUTE_TTL
      const now = Math.floor(Date.now() / 1000);
      const sessionStart = payload.sessionStart ?? payload.iat;
      if (
        sessionStart === undefined ||
        now - sessionStart > SESSION_ABSOLUTE_TTL
      ) {
        throw new UnauthorizedException({ code: ERROR_CODES.AUTH_SESSION_REVOKED, message: "会话已超过最长有效期，请重新登录" });
      }

      return payload as {
        sub: string;
        jti?: string;
        tokenType?: string;
        sessionStart?: number;
        fam?: string;
        iat?: number;
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      // jsonwebtoken 的 TokenExpiredError/JsonWebTokenError 是普通 Error，
      // 若不转换会被全局过滤器当作未知异常返回 500
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "刷新令牌无效或已过期" });
    }
  }

  // ===================================================================
  // Refresh Token 存储与清除
  // ===================================================================

  /**
   * 若给定 Refresh Token 仍是数据库中的当前会话，则原子撤销
   *
   * 登出必须满足「撤销即失效」：已轮换/改密撤销的旧 RT 不能再影响
   * 当前会话（否则泄露过的旧 RT 可在 7 天内反复把用户踢下线）。
   * 这里用一条条件 UPDATE 同时清空哈希并递增 authVersion，避免
   * 「先比对、后更新」之间插入新登录的竞态。
   *
   * @param userId - 用户 ID
   * @param token - 待撤销的原始 Refresh Token
   * @returns true 表示确实撤销了当前会话；false 表示该 RT 已不是当前会话
   */
  async revokeSessionIfMatches(
    userId: bigint,
    token: string,
  ): Promise<boolean> {
    const hashed = this.hashRefreshToken(token);
    const result = await this.prisma.sysUser.updateMany({
      where: { userId, refreshTokenHash: hashed },
      data: { refreshTokenHash: null, authVersion: { increment: 1 } },
    });
    if (result.count > 0) return true;

    // 兼容升级前的 bcrypt 哈希：无法用 HMAC 条件匹配，先校验再条件更新
    const user = await this.prisma.sysUser.findUnique({
      where: { userId },
      select: { refreshTokenHash: true },
    });
    const stored = user?.refreshTokenHash;
    if (stored?.startsWith("$2") && (await bcrypt.compare(token, stored))) {
      const legacy = await this.prisma.sysUser.updateMany({
        where: { userId, refreshTokenHash: stored },
        data: { refreshTokenHash: null, authVersion: { increment: 1 } },
      });
      return legacy.count > 0;
    }
    return false;
  }

  /**
   * 按调用方读到的当前哈希条件吊销会话
   *
   * 用于 Refresh Token 复用检测：请求携带的旧 Token 已不是数据库中的
   * 当前值，但它所属会话（family）仍是当前会话，因此需要吊销「当前」
   * 会话。条件锁定读到的哈希，避免误伤期间刚完成的新登录。
   *
   * @param userId - 用户 ID
   * @param expectedHash - 请求开始处理时读到的 refreshTokenHash
   * @returns true 表示确实吊销了当前会话
   */
  async revokeSessionByHash(
    userId: bigint,
    expectedHash: string,
  ): Promise<boolean> {
    const result = await this.prisma.sysUser.updateMany({
      where: { userId, refreshTokenHash: expectedHash },
      data: { refreshTokenHash: null, authVersion: { increment: 1 } },
    });
    return result.count > 0;
  }

  /**
   * 撤销用户全部会话
   *
   * 用于未携带 Refresh Token 的登出（Cookie 丢失/非浏览器客户端）：
   * 清空哈希并递增 authVersion，使已签发的 Access Token 与 Refresh Token
   * 同时失效。条件更新保证幂等，用户不存在时返回 false。
   *
   * @param userId - 用户 ID
   * @returns true 表示确实撤销了会话
   */
  async revokeAllSessions(userId: bigint): Promise<boolean> {
    const result = await this.prisma.sysUser.updateMany({
      where: { userId },
      data: { refreshTokenHash: null, authVersion: { increment: 1 } },
    });
    return result.count > 0;
  }

  /**
   * 验证 Access Token 并返回会话校验所需的声明（用于登出兜底）
   *
   * 只接受显式签发的 access 令牌；过期/伪造一律抛 UnauthorizedException。
   * 兼容升级前未携带 authVersion 的 Access Token，按 0 处理。
   */
  verifyAccessToken(token: string): { sub: string; authVersion: number } {
    try {
      const payload = this.jwtService.verify<{
        sub?: string;
        jti?: string;
        tokenType?: string;
        authVersion?: number;
      }>(token);
      if (
        !payload.sub ||
        payload.jti ||
        (payload.tokenType && payload.tokenType !== "access")
      ) {
        throw new UnauthorizedException({ code: ERROR_CODES.AUTH_TOKEN_INVALID, message: "访问令牌无效" });
      }
      return {
        sub: payload.sub,
        authVersion:
          typeof payload.authVersion === "number" ? payload.authVersion : 0,
      };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_TOKEN_EXPIRED, message: "访问令牌无效或已过期" });
    }
  }

  /**
   * 计算 Refresh Token 的 HMAC-SHA256 哈希
   *
   * 使用 JWT_SECRET 作为密钥，输出固定 64 位十六进制字符串，
   * 避免 bcrypt 72 字节截断导致长 Token 尾部被忽略。
   */
  private hashRefreshToken(token: string): string {
    const secret = process.env["JWT_SECRET"];
    if (!secret) {
      // 启动时 env.ts 已校验过 JWT_SECRET，这里只是防御性兜底：
      // 属于服务端配置错误，用 5xx 领域异常而不是裸 Error。
      throw new InternalServerErrorException({
        code: ERROR_CODES.INTERNAL_ERROR,
        message: "认证服务配置错误：JWT_SECRET 未设置",
      });
    }
    return createHmac("sha256", secret).update(token).digest("hex");
  }

  /**
   * 校验 Refresh Token 与数据库哈希是否匹配
   *
   * 兼容升级前的 bcrypt 哈希：首次刷新成功后会自动改写为 HMAC。
   */
  async validateRefreshToken(
    token: string,
    storedHash: string,
  ): Promise<boolean> {
    if (storedHash.startsWith("$2")) {
      return bcrypt.compare(token, storedHash);
    }
    const expected = Buffer.from(storedHash, "hex");
    const actual = Buffer.from(this.hashRefreshToken(token), "hex");
    if (expected.length !== actual.length) return false;
    return timingSafeEqual(expected, actual);
  }

  /**
   * 将 Refresh Token 以 HMAC-SHA256 哈希形式存储到数据库
   *
   * 支持条件更新：当 oldHash 存在时，仅当数据库中的哈希与 oldHash 匹配时才更新，
   * 防止并发刷新请求导致的竞态条件；当 expectedAuthVersion 存在时，仅当数据库中的
   * authVersion 与之一致才更新，防止登录期间改密/重置/登出后旧密码会话重新落库。
   *
   * @param userId - 用户ID
   * @param token - 原始 Refresh Token
   * @param oldHash - 旧的 Refresh Token 哈希（可选，用于条件更新）
   * @param expectedAuthVersion - 读取凭据时的 authVersion（可选，用于登录 CAS；0 也是有效值）
   * @returns 存储结果：success=true 表示成功，success=false 表示条件未命中（已被其他请求刷新或会话已失效）
   */
  async storeRefreshToken(
    userId: bigint,
    token: string,
    oldHash?: string,
    expectedAuthVersion?: number,
  ): Promise<{ success: boolean }> {
    const hashed = this.hashRefreshToken(token);
    const where: {
      userId: bigint;
      refreshTokenHash?: string;
      authVersion?: number;
    } = { userId };
    if (oldHash) {
      where.refreshTokenHash = oldHash;
    }
    // authVersion 默认值为 0，必须用 !== undefined 判断，不能按真值省略
    if (expectedAuthVersion !== undefined) {
      where.authVersion = expectedAuthVersion;
    }
    // updateMany 幂等：并发删除用户时 update 会因软删除扩展注入
    // deletedAt:null 而抛 P2025；count=0 表示目标已不可写或条件未命中。
    const result = await this.prisma.sysUser.updateMany({
      where,
      data: { refreshTokenHash: hashed },
    });
    return { success: result.count > 0 };
  }

  /**
   * 清除数据库中用户的 Refresh Token 哈希
   *
   * @param userId - 用户ID（number、bigint 或字符串）
   */
  async clearRefreshToken(userId: number | bigint | string): Promise<void> {
    // 用 updateMany 保持幂等：用户被软删除时 update 会因软删除扩展注入
    // deletedAt:null 而抛 P2025，导致登出 500。
    await this.prisma.sysUser.updateMany({
      where: { userId: BigInt(userId) },
      data: { refreshTokenHash: null },
    });
  }
}

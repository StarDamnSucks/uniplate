/**
 * @file 认证服务（编排层）
 *
 * 负责编排认证流程，将具体操作委托给专注的子服务：
 * - AuthTokenService：JWT 签发、存储、验证、黑名单
 * - AuthSecurityService：登录锁定、CSRF Token 管理
 * - AuthUserService：用户查询、角色/权限组装
 *
 * 职责分离：本服务仅负责流程编排（login/refresh/logout），
 * 不直接操作数据库、Redis 或 JWT。Cookie 设置由控制器负责。
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
  Logger,
} from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import { PrismaService, type CurrentUser } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { RbacCacheService } from "../rbac/rbac-cache.service";
import { UserAccessService } from "../user/user-access.service";
import { RefreshParams } from "./auth-http.service";
import { AuthTokenService, UserInfo } from "./auth-token.service";
import { AuthTokenBlacklistService } from "./auth-token-blacklist.service";
import { AuthTokenRotationService } from "./auth-token-rotation.service";
import { AuthSecurityService } from "./auth-security.service";
import { AuthUserService } from "./auth-user.service";
import { constantTimeEqual } from "./constant-time-equal";
import { UserRoleService } from "../user/user-role.service";
import { PrivacyConsentService } from "./privacy-consent.service";
import { parseUserAgent } from "./user-agent";
import { getStaticIpLocation, lookupIpLocation } from "./ip-location";
import { ACTIVE_ROLE_FILTER } from "../rbac/relation-filters";
import { buildAnonymizedUserUpdate } from "../user/user-anonymization";
import { AccountDataExportDto } from "./dto/account-data-export.dto";
import {
  ACCOUNT_LOCKOUT_TTL,
  BCRYPT_SALT_ROUNDS,
  LOGIN_LOCKOUT_TTL,
  MAX_ACCOUNT_LOGIN_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
} from "./auth.constants";

/**
 * 登录失败统一文案
 *
 * 不区分「用户不存在 / 密码错误 / 账号已停用」：登录日志对持有
 * `monitor:logininfor:list` 的角色可见，区分原因等于提供账号枚举能力。
 */
const LOGIN_FAILURE_MESSAGE = "用户名或密码错误";

/**
 * 个人数据导出中每类记录的最大条数
 *
 * 日志表可能积累多年数据，一次性全量导出会打爆内存；导出文件附带的
 * notice 会说明这是有上限的摘要，完整审计数据仍需通过日志保留策略处理。
 */
const EXPORT_ROW_LIMIT = 5000;

/**
 * 认证服务（编排层）
 *
 * 协调 login/refresh/logout 流程，不包含具体实现细节。
 * 各步骤的实现由对应的子服务完成。
 *
 * 会话策略：单会话。每次登录覆盖用户唯一的 Refresh Token 哈希，
 * 多设备同时在线会互相踢下线，这是产品的明确选择。
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly authToken: AuthTokenService,
    private readonly authTokenBlacklist: AuthTokenBlacklistService,
    private readonly authTokenRotation: AuthTokenRotationService,
    private readonly authSecurity: AuthSecurityService,
    private readonly authUser: AuthUserService,
    private readonly userRole: UserRoleService,
    private readonly prisma: PrismaService,
    private readonly rbacCache: RbacCacheService,
    private readonly userAccess: UserAccessService,
    private readonly privacyConsent: PrivacyConsentService,
  ) {}

  /**
   * 用户登录
   *
   * 编排流程：锁定检查 → 用户验证 → 密码验证 → 状态检查
   *   → 清除失败计数 → 查角色 → 签令牌 → 存储 RT → Rotation IAT → CSRF → 登录日志
   *
   * @param username - 用户名
   * @param password - 明文密码
   * @param ip - 客户端 IP（可选）
   * @param userAgent - 客户端 User-Agent（可选，用于登录日志）
   * @returns 包含 accessToken、refreshToken 和 csrfToken 的对象
   * @throws UnauthorizedException 用户名不存在、密码错误或账号已停用
   */
  async login(
    username: string,
    password: string,
    ip?: string,
    userAgent?: string,
  ) {
    const failKey = this.authSecurity.getFailKey(username, ip);
    const accountFailKey = this.authSecurity.getAccountFailKey(username);
    // 原子占用一次尝试：并发请求各自拿到不同计数，超限在 bcrypt 之前拒绝
    await this.authSecurity.reserveLoginAttempt(
      failKey,
      LOGIN_LOCKOUT_TTL,
      MAX_LOGIN_ATTEMPTS,
    );

    const user = await this.authUser.findByUsername(username);
    if (!user) {
      // 用户不存在时通过 dummy hash 保持一致的 bcrypt 耗时。
      // 账号维度计数只对「已存在用户 + 密码错误」递增，避免匿名者用随机
      // 用户名批量制造 auth:fail:account:* key。
      await bcrypt.compare(password, this.authSecurity.getDummyHash());
      await this.recordLoginLog(
        username,
        ip,
        0,
        LOGIN_FAILURE_MESSAGE,
        userAgent,
      );
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_INVALID_CREDENTIALS, message: "用户名或密码错误" });
    }

    const passwordValid = await bcrypt.compare(password, user.password);
    if (!passwordValid) {
      // 账号维度放在密码校验之后：正确密码永远不应被「定向锁号」拦截，
      // 只有错误密码才累计并在超限时提示锁定。IP 维度仍在 bcrypt 之前
      // 拒绝，单 IP 的并发爆破依旧不会打到密码哈希。
      await this.authSecurity.reserveLoginAttempt(
        accountFailKey,
        ACCOUNT_LOCKOUT_TTL,
        MAX_ACCOUNT_LOGIN_ATTEMPTS,
      );
      await this.recordLoginLog(
        username,
        ip,
        0,
        LOGIN_FAILURE_MESSAGE,
        userAgent,
      );
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_INVALID_CREDENTIALS, message: "用户名或密码错误" });
    }

    if (user.status !== 1) {
      await this.recordLoginLog(
        username,
        ip,
        0,
        LOGIN_FAILURE_MESSAGE,
        userAgent,
      );
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_INVALID_CREDENTIALS, message: "用户名或密码错误" });
    }

    // 查询角色 ID 列表，编码进 JWT
    const roleIds = await this.authUser.getUserRoleIds(user.userId);

    const userInfo: UserInfo = {
      userId: user.userId,
      username: user.username,
      nickname: user.nickname || "",
      isAdmin: user.isAdmin,
      deptId: user.deptId ?? null,
      status: user.status,
      roleIds,
      mustChangePassword: user.mustChangePassword ?? false,
      authVersion: user.authVersion ?? 0,
    };

    const { accessToken, refreshToken, refreshJti } =
      await this.authToken.generateTokens(userInfo);
    const stored = await this.authToken.storeRefreshToken(
      user.userId,
      refreshToken,
    );
    // 用户在「查库成功 → 存哈希」之间被软删/停用时 updateMany 命中 0 行。
    // 此时继续返回 accessToken 只会得到一个 15 分钟内可用、却永远无法续期的
    // 会话，与 refresh 路径保持一致：失败即 401。
    if (!stored.success) {
      await this.recordLoginLog(username, ip, 0, "会话创建失败", userAgent);
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_INVALID_CREDENTIALS, message: "用户名或密码错误" });
    }
    await this.authTokenRotation.storeRotationJti(user.userId, refreshToken);

    // 会话真正建立后才清除失败计数：否则 storeRefreshToken 失败
    // （用户在查库与写入之间被停用/软删）会白白清空爆破计数。
    await this.authSecurity.clearLoginFailures(failKey);
    await this.authSecurity.clearAccountFailures(accountFailKey);

    // 单会话策略：登录前清掉该用户旧的 CSRF key，避免每次登录遗留
    // 7 天的无效 key（只影响缓存，不影响当前会话）。
    await this.authSecurity.clearCsrfToken(user.userId);
    const csrfToken = await this.authSecurity.generateCsrfToken(
      user.userId,
      refreshJti,
    );

    await this.recordLoginLog(username, ip, 1, "", userAgent);
    await this.authUser.updateLoginInfo(user.userId, ip);
    // 登录成功即视为同意当前隐私政策；同一版本幂等，版本升级后追加新记录。
    await this.privacyConsent.recordLoginConsent(user.userId, ip, userAgent);

    return {
      accessToken,
      refreshToken,
      csrfToken,
      mustChangePassword: user.mustChangePassword ?? false,
    };
  }

  /**
   * 刷新令牌
   *
   * 编排流程：参数校验 → CSRF 基础校验 → JWT 验证 → CSRF 增强校验
   *   → 查用户 → 比对 RT 哈希 → Rotation 检测 → 查角色 → 签新令牌 → 存新 RT → 新 CSRF
   *
   * @param params - 刷新令牌所需参数（refreshToken / csrfToken / csrfHeader）
   * @returns 包含 accessToken、refreshToken 和 csrfToken 的对象
   * @throws UnauthorizedException 缺少 Token、CSRF 校验失败或 Token 无效
   */
  async refresh(params: RefreshParams) {
    const { refreshToken, csrfToken, csrfHeader } = params;

    // ---- 输入校验 ----
    if (!refreshToken) throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "缺少刷新令牌" });
    // 常量时间比较：普通 !== 会按字节提前返回，可被用来逐位试探 Token。
    if (!csrfToken || !constantTimeEqual(csrfToken, csrfHeader))
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_CSRF_INVALID, message: "CSRF 校验失败" });

    // ---- 解密 Payload，获取用户标识 ----
    const payload = this.authToken.verifyRefreshToken(refreshToken);

    // ---- CSRF 增强校验（Redis 存储值比对） ----
    if (payload.sub) {
      await this.authSecurity.validateRefreshCsrf(
        String(payload.sub),
        csrfToken,
        payload.jti,
      );
    }

    // ---- 查询用户 ----
    const user = await this.authUser.findById(payload.sub);
    if (!user) throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "用户不存在" });
    // 停用用户即使持有有效 Refresh Token 也不允许续期
    if (user.status !== 1)
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_ACCOUNT_DISABLED, message: "账号已停用，请重新登录" });

    // ---- 比对 Refresh Token 哈希 ----
    const storedHash = user.refreshTokenHash;
    if (!storedHash) throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "刷新令牌不存在" });

    const tokenValid = await this.authToken.validateRefreshToken(
      refreshToken,
      storedHash,
    );
    if (!tokenValid) {
      // JWT 合法但哈希已不是当前值：可能是当前会话的旧 Token 被复用，
      // 也可能是已被新登录取代的旧会话重放。前者吊销当前会话并告警，
      // 后者只拒绝请求，避免旧 Token 变成踢人工具。
      await this.handleRefreshTokenReuse(user, payload, storedHash, params);
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "刷新令牌无效" });
    }

    // ---- Rotation 检测 ----
    const rotation = await this.authTokenRotation.verifyRotation(
      user.userId,
      payload.jti,
      storedHash,
    );
    if (!rotation.valid) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: rotation.reason });
    }

    // ---- 查询角色 ----
    const roleIds = await this.authUser.getUserRoleIds(user.userId);

    const userInfo: UserInfo = {
      userId: user.userId,
      username: user.username,
      nickname: user.nickname || "",
      isAdmin: user.isAdmin,
      deptId: user.deptId ?? null,
      status: user.status,
      roleIds,
      mustChangePassword: user.mustChangePassword ?? false,
      authVersion: user.authVersion ?? 0,
    };

    // ---- 签发新令牌（沿用首次登录的 sessionStart，限制绝对会话时长） ----
    const tokens = await this.authToken.generateTokens(
      userInfo,
      payload.sessionStart ?? payload.iat,
      payload.fam ??
        String(payload.sessionStart ?? payload.iat ?? ""),
    );
    const storeResult = await this.authToken.storeRefreshToken(
      user.userId,
      tokens.refreshToken,
      storedHash,
    );

    // 单会话策略：条件更新失败说明另一个请求已经完成轮换。
    // 前端通过跨标签页刷新锁串行化刷新；服务端明确返回 401，不再做不安全的 token 复用。
    if (!storeResult.success) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_REFRESH_INVALID, message: "刷新令牌已失效，请重新登录" });
    }

    await this.authTokenRotation.storeRotationJti(
      user.userId,
      tokens.refreshToken,
    );

    const newCsrfToken = await this.authSecurity.generateCsrfToken(
      user.userId,
      tokens.refreshJti,
    );

    // 删除旧会话的 CSRF key，避免每次刷新遗留一个 7 天 TTL 的 key
    if (payload.jti) {
      await this.authSecurity.clearCsrfToken(user.userId, payload.jti);
    }

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      csrfToken: newCsrfToken,
      mustChangePassword: user.mustChangePassword ?? false,
    };
  }

  /**
   * 修改当前用户密码
   *
   * 校验原密码后更新密码、清除强制改密标记，并撤销 Refresh Token/轮换状态，
   * 当前 Access Token 会被加入黑名单。
   *
   * @param userId - 用户ID
   * @param oldPassword - 原密码
   * @param newPassword - 新密码
   * @param accessToken - 当前 Access Token（可选，用于加入黑名单）
   */
  async changePassword(
    userId: string | number | bigint,
    oldPassword: string,
    newPassword: string,
    accessToken?: string,
  ) {
    if (oldPassword === newPassword) {
      throw new BadRequestException({ code: ERROR_CODES.AUTH_PASSWORD_SAME, message: "新密码不能与原密码相同" });
    }

    const user = await this.prisma.sysUser.findFirst({
      where: { userId: BigInt(userId) },
      select: { password: true, status: true },
    });
    if (!user || user.status !== 1) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_ACCOUNT_DISABLED, message: "用户不存在或已停用" });
    }

    const valid = await bcrypt.compare(oldPassword, user.password);
    if (!valid) {
      throw new BadRequestException({ code: ERROR_CODES.AUTH_PASSWORD_INCORRECT, message: "原密码不正确" });
    }

    await this.prisma.sysUser.update({
      where: { userId: BigInt(userId) },
      data: {
        password: await bcrypt.hash(newPassword, BCRYPT_SALT_ROUNDS),
        mustChangePassword: false,
        refreshTokenHash: null,
        authVersion: { increment: 1 },
      },
    });

    await this.rbacCache.invalidateFor({
      entity: "user",
      id: BigInt(userId),
      fields: ["status"],
    });
    await this.authTokenRotation.clearRotationKey(userId);
    await this.authSecurity.clearCsrfToken(userId);
    if (accessToken) {
      await this.authTokenBlacklist.blacklistAccessToken(accessToken);
    }

    return { success: true };
  }

  /**
   * 用户登出
   *
   * 清除 Refresh Token 哈希 + Rotation key + CSRF Token，
   * 并将 Access Token 加入黑名单（纵深防御）。
   * Cookie 清除由控制器负责。
   *
   * @param userId - 用户ID
   * @param accessToken - 当前 Access Token（可选，用于加入黑名单）
   * @returns 操作成功标识
   */
  async logout(
    userId: number | bigint | string,
    accessToken?: string,
    refreshToken?: string,
  ) {
    let refreshJti: string | undefined;
    if (refreshToken) {
      try {
        refreshJti = this.authToken.verifyRefreshToken(refreshToken).jti;
      } catch {
        // Refresh Token 无效或已过期时仍允许登出
      }
    }

    // 撤销语义：
    // - 携带 RT：只有它仍是数据库中的当前会话才撤销。已轮换/改密撤销的
    //   旧 RT 不得再推进 authVersion，否则泄露过的旧 RT 可在 7 天内反复
    //   把用户当前会话踢下线（单会话策略下尤其明显）。
    // - 未携带 RT（Cookie 丢失/非浏览器客户端）：凭已验证的 userId 撤销
    //   全部会话，避免「只拉黑当前 AT、RT 仍可续期 7 天」。
    let revoked = false;
    try {
      if (refreshToken) {
        revoked = await this.authToken.revokeSessionIfMatches(
          BigInt(userId),
          refreshToken,
        );
      } else {
        const result = await this.prisma.sysUser.updateMany({
          where: { userId: BigInt(userId) },
          data: { refreshTokenHash: null, authVersion: { increment: 1 } },
        });
        revoked = result.count > 0;
      }
    } catch (error) {
      this.logger.warn(
        "登出撤销会话失败",
        error instanceof Error ? error.message : String(error),
      );
    }

    if (revoked) {
      await this.rbacCache.invalidateFor({
        entity: "user",
        id: BigInt(userId),
        fields: ["status"],
      });
      await this.authTokenRotation.clearRotationKey(userId);
    }
    // 仅清理该 RT 对应会话的 CSRF key；旧 RT 不应影响新会话的 key
    await this.authSecurity.clearCsrfToken(userId, refreshJti);

    if (accessToken) {
      await this.authTokenBlacklist.blacklistAccessToken(accessToken);
    }

    return { success: true };
  }

  /**
   * 凭 Refresh Token 登出（供公开登出接口使用）
   *
   * Access Token 可能已过期或被客户端丢弃，此时仍应允许用户撤销服务端
   * 会话。优先从 Refresh Token 解析 userId；解析失败时至少把当前
   * Access Token 加入黑名单，并始终由控制器清除 Cookie。
   *
   * @param refreshToken - HttpOnly Cookie 中的 Refresh Token
   * @param accessToken - Authorization 头中的 Access Token（可选）
   */
  async logoutByRefreshToken(refreshToken?: string, accessToken?: string) {
    let userId: string | undefined;
    let refreshTokenUsable = false;
    if (refreshToken) {
      try {
        userId = this.authToken.verifyRefreshToken(refreshToken).sub;
        refreshTokenUsable = true;
      } catch {
        // 无效或已过期的 Refresh Token 无法定位会话，继续尝试 AT
      }
    }

    // RT 不可用时用 AT 解出 userId，仍执行服务端撤销（RT 可能已丢失但
    // 会话哈希仍在），避免「登出后 RT 仍可续期」。
    if (!userId && accessToken) {
      try {
        userId = this.authToken.verifyAccessToken(accessToken).sub;
      } catch {
        // AT 也过期/无效：只能清理当前 AT 黑名单
      }
    }

    if (userId) {
      // 无效 RT 不能参与条件匹配（否则会走「不匹配 → 不撤销」分支），
      // 此时按「未携带 RT」处理，撤销该用户全部会话。
      return this.logout(
        userId,
        accessToken,
        refreshTokenUsable ? refreshToken : undefined,
      );
    }

    if (accessToken) {
      try {
        await this.authTokenBlacklist.blacklistAccessToken(accessToken);
      } catch (error) {
        this.logger.warn(
          "登出时写入 Access Token 黑名单失败",
          error instanceof Error ? error.message : String(error),
        );
      }
    }

    return { success: true };
  }

  // ===================================================================
  // 私有辅助方法
  // ===================================================================

  /**
   * 处理 Refresh Token 复用
   *
   * 仅在确认是当前 token family 的旧 Token 被重放时吊销会话：
   * 清空 Refresh Token 哈希、递增 authVersion（旧 Access Token 立即失效）、
   * 清理 Rotation/CSRF 状态并写入安全告警日志。
   *
   * 条件更新锁定请求开始时读到的哈希：若期间用户重新登录，不会误伤新会话。
   *
   * @param user - 请求开始时查到的用户
   * @param payload - 已通过 JWT 校验的 Refresh Token payload
   * @param storedHash - 请求开始时数据库中的 refreshTokenHash
   * @param params - 刷新请求参数（含 IP/User-Agent，用于审计日志）
   */
  private async handleRefreshTokenReuse(
    user: { userId: bigint; username: string },
    payload: { jti?: string; fam?: string },
    storedHash: string,
    params: RefreshParams,
  ): Promise<void> {
    const { reuse } = await this.authTokenRotation.detectReuse(
      user.userId,
      payload.jti,
      payload.fam,
    );
    if (!reuse) {
      this.logger.warn(
        `旧会话的 Refresh Token 重放，已忽略（用户 ${user.userId}）`,
      );
      return;
    }

    let revoked = false;
    try {
      revoked = await this.authToken.revokeSessionByHash(
        user.userId,
        storedHash,
      );
    } catch (error) {
      // 吊销失败不能把原本的 401 变成 500；至少留下告警供排查
      this.logger.error(
        `Refresh Token 复用后吊销会话失败（用户 ${user.userId}）`,
        error instanceof Error ? error.message : String(error),
      );
      return;
    }
    if (!revoked) {
      this.logger.warn(
        `检测到 Refresh Token 复用，但当前会话已变化，跳过吊销（用户 ${user.userId}）`,
      );
      return;
    }

    await this.rbacCache.invalidateFor({
      entity: "user",
      id: user.userId,
      fields: ["status"],
    });
    await this.authTokenRotation.clearRotationKey(user.userId);
    await this.authSecurity.clearCsrfToken(user.userId);
    this.logger.error(
      `检测到 Refresh Token 复用，已吊销会话（用户 ${user.userId}）`,
    );
    await this.recordLoginLog(
      user.username,
      params.ip,
      0,
      "检测到刷新令牌复用，已吊销会话，请重新登录",
      params.userAgent,
    );
  }

  /**
   * 记录登录日志
   *
   * 登录成功或失败时异步记录日志。日志写入失败不影响登录流程。
   */
  private async recordLoginLog(
    username: string,
    ip?: string,
    status = 0,
    msg = "",
    userAgent?: string,
  ) {
    try {
      const parsedAgent = parseUserAgent(userAgent);
      const staticLocation = ip ? getStaticIpLocation(ip) : "";
      const info = await this.prisma.sysLoginInfo.create({
        data: {
          username,
          ipAddress: ip || "",
          loginLocation: staticLocation ?? "",
          browser: parsedAgent.browser,
          operationSystem: parsedAgent.os,
          status,
          msg,
          loginTime: new Date(),
        },
      });

      // 公网 IP 且配置了 Geo API 时异步补全，不阻塞登录响应
      if (ip && staticLocation === null) {
        void lookupIpLocation(ip)
          .then((location) => {
            if (!location) return;
            return this.prisma.sysLoginInfo.update({
              where: { infoId: info.infoId },
              data: { loginLocation: location },
            });
          })
          .catch((error: unknown) => {
            this.logger.warn(
              "登录地点补全失败",
              error instanceof Error ? error.message : String(error),
            );
          });
      }
    } catch {
      // 登录日志记录失败不应影响登录流程
    }
  }

  /**
   * 解除指定用户名的登录锁定（管理员操作）
   *
   * 账号维度锁定没有自动解锁入口，因此这里必须复用用户域的访问控制：
   * 只持有 system:user:edit 的操作者不能解锁数据范围外、超管或角色层级
   * 高于自己的账号，否则账号锁定策略可被反复抵消。
   *
   * @param username - 目标用户名
   * @param currentUser - 当前登录用户
   * @returns 是否成功与清理的计数键数量
   */
  async unlockAccount(username: string, currentUser: CurrentUser) {
    const target = await this.userAccess.findManageableUserByUsernameOrThrow(
      username,
      currentUser,
    );
    const cleared = await this.authSecurity.unlockAccount(target.username);
    this.logger.warn(
      `管理员解除登录锁定: ${target.username.trim().toLowerCase()}（清理 ${cleared} 个计数键）`,
    );
    return { success: true, cleared };
  }

  /**
   * 获取当前用户信息
   *
   * 委托给 AuthUserService 查询用户、角色和权限。
   *
   * @param userId - 用户 ID
   * @returns 用户信息（含角色和权限列表）
   */
  async getCurrentUser(userId: number | string) {
    return this.authUser.getCurrentUser(userId);
  }

  /**
   * 注销当前用户账号（自助注销）
   *
   * 校验密码后软删除并匿名化 PII，同时清空 Refresh Token、递增
   * authVersion、清理角色关联与缓存，使该账号所有会话立即失效。
   * 超级管理员不允许自助注销，避免把系统锁死。
   *
   * @param userId - 当前用户 ID
   * @param password - 当前密码（二次确认）
   * @param accessToken - 当前 Access Token（可选，加入黑名单）
   * @returns 操作成功标识
   */
  async deleteAccount(
    userId: number | string | bigint,
    password: string,
    accessToken?: string,
  ) {
    const id = BigInt(userId);
    const user = await this.prisma.sysUser.findFirst({
      where: { userId: id },
      select: { password: true, status: true, isAdmin: true },
    });
    if (!user || user.status !== 1) {
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_ACCOUNT_DISABLED,
        message: "用户不存在或已停用",
      });
    }
    if (user.isAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.AUTH_FORBIDDEN,
        message: "超级管理员账号不能注销",
      });
    }

    const valid = await bcrypt.compare(password, user.password);
    if (!valid) {
      throw new BadRequestException({
        code: ERROR_CODES.AUTH_PASSWORD_INCORRECT,
        message: "密码不正确",
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.sysUser.updateMany({
        where: { userId: id },
        data: buildAnonymizedUserUpdate(id),
      });
      if (updated.count === 0) {
        throw new UnauthorizedException({
          code: ERROR_CODES.UNAUTHORIZED,
          message: "用户不存在",
        });
      }
      await this.userRole.removeByUserIds(tx, [id]);
    });

    await this.rbacCache.invalidateFor({
      entity: "user",
      id,
      fields: ["status", "permissions"],
    });
    await this.authTokenRotation.clearRotationKey(id);
    await this.authSecurity.clearCsrfToken(id);
    if (accessToken) {
      await this.authTokenBlacklist.blacklistAccessToken(accessToken);
    }

    return { success: true };
  }

  /**
   * 导出当前用户的个人数据
   *
   * 汇总账号资料、角色、登录记录与操作记录（含归档表），供用户行使
   * 数据访问/可携带权。只查询当前登录用户自己的数据；密码哈希、
   * Refresh Token 等认证凭据永不导出。
   *
   * @param userId - 当前用户 ID
   * @returns 结构化导出数据
   */
  async exportAccountData(
    userId: number | string | bigint,
  ): Promise<AccountDataExportDto> {
    const id = BigInt(userId);
    const user = await this.prisma.sysUser.findFirst({
      where: { userId: id },
      select: {
        userId: true,
        username: true,
        nickname: true,
        email: true,
        phoneNumber: true,
        avatar: true,
        status: true,
        deptId: true,
        loginIp: true,
        loginDate: true,
        createTime: true,
        updateTime: true,
        remark: true,
      },
    });
    if (!user) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: "用户不存在",
      });
    }

    const [
      userRoles,
      dept,
      loginOnline,
      loginArchived,
      operationOnline,
      operationArchived,
    ] = await Promise.all([
      this.prisma.sysUserRole.findMany({
        where: { userId: id, role: ACTIVE_ROLE_FILTER },
        select: {
          role: { select: { roleId: true, roleKey: true, roleName: true } },
        },
      }),
      user.deptId
        ? this.prisma.sysDept.findFirst({
            where: { deptId: user.deptId },
            select: { deptId: true, deptName: true },
          })
        : Promise.resolve(null),
      this.prisma.sysLoginInfo.findMany({
        where: { username: user.username },
        orderBy: { loginTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          loginTime: true,
          ipAddress: true,
          loginLocation: true,
          browser: true,
          operationSystem: true,
          status: true,
          msg: true,
        },
      }),
      this.prisma.sysLoginInfoArchive.findMany({
        where: { username: user.username },
        orderBy: { loginTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          loginTime: true,
          ipAddress: true,
          loginLocation: true,
          browser: true,
          operationSystem: true,
          status: true,
          msg: true,
        },
      }),
      this.prisma.sysOperationLog.findMany({
        where: { userId: id },
        orderBy: { operationTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          operationTime: true,
          requestModule: true,
          requestUrl: true,
          operatorIp: true,
          status: true,
          costTime: true,
        },
      }),
      this.prisma.sysOperationLogArchive.findMany({
        where: { userId: id },
        orderBy: { operationTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          operationTime: true,
          requestModule: true,
          requestUrl: true,
          operatorIp: true,
          status: true,
          costTime: true,
        },
      }),
    ]);

    const loginHistory = [
      ...loginOnline.map((row) => ({ ...row, archived: false })),
      ...loginArchived.map((row) => ({ ...row, archived: true })),
    ]
      .sort((a, b) => b.loginTime.getTime() - a.loginTime.getTime())
      .slice(0, EXPORT_ROW_LIMIT)
      .map((row) => ({
        loginTime: row.loginTime.toISOString(),
        ipAddress: row.ipAddress,
        loginLocation: row.loginLocation,
        browser: row.browser,
        operationSystem: row.operationSystem,
        status: row.status,
        msg: row.msg,
        archived: row.archived,
      }));

    const operationHistory = [
      ...operationOnline.map((row) => ({ ...row, archived: false })),
      ...operationArchived.map((row) => ({ ...row, archived: true })),
    ]
      .sort((a, b) => b.operationTime.getTime() - a.operationTime.getTime())
      .slice(0, EXPORT_ROW_LIMIT)
      .map((row) => ({
        operationTime: row.operationTime.toISOString(),
        requestModule: row.requestModule,
        requestUrl: row.requestUrl,
        operatorIp: row.operatorIp,
        status: row.status,
        costTime: row.costTime,
        archived: row.archived,
      }));

    return {
      exportedAt: new Date().toISOString(),
      formatVersion: 1,
      account: {
        id: String(user.userId),
        username: user.username,
        nickname: user.nickname,
        email: user.email ?? "",
        phoneNumber: user.phoneNumber ?? "",
        avatar: user.avatar ?? "",
        status: user.status,
        deptId: user.deptId === null ? null : String(user.deptId),
        deptName: dept?.deptName ?? null,
        loginIp: user.loginIp ?? "",
        loginDate: user.loginDate?.toISOString() ?? null,
        createTime: user.createTime.toISOString(),
        updateTime: user.updateTime.toISOString(),
        remark: user.remark ?? null,
      },
      roles: userRoles.map(({ role }) => ({
        id: String(role.roleId),
        key: role.roleKey,
        name: role.roleName,
      })),
      loginHistory,
      operationHistory,
      notice:
        "本文件仅包含当前账号可自助访问的数据：账号资料、角色关联、登录记录与操作记录" +
        `（每类最多 ${EXPORT_ROW_LIMIT} 条，含已归档记录）。` +
        "密码哈希、刷新令牌等认证凭据不会导出。" +
        "安全审计日志按系统日志保留策略保存；注销账号后账号资料会被匿名化，角色关联会被删除。",
    };
  }
}

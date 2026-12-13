/**
 * @file 认证安全服务
 *
 * 负责登录失败追踪、账号锁定、CSRF Token 管理等安全相关功能。
 * 将安全逻辑从 AuthService 剥离，使其专注于编排。
 *
 * 安全机制：
 * - 渐进式登录锁定：MAX_LOGIN_ATTEMPTS 次失败后锁定 LOGIN_LOCKOUT_TTL 秒
 * - 双轨制计数器：Redis（Lua 脚本原子操作）+ 内存 Map 后备
 * - CSRF 双重提交校验（Cookie vs Header）+ Redis 存储增强
 * - Timing Attack 防护：用户不存在时仍执行 bcrypt.compare
 */

import { Injectable, UnauthorizedException, Logger } from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import * as crypto from "crypto";
import { RedisService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import {
  ACCOUNT_LOCKOUT_TTL,
  LOGIN_LOCKOUT_TTL,
  MAX_ACCOUNT_LOGIN_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
  REFRESH_TOKEN_TTL,
} from "./auth.constants";

/**
 * 认证安全服务
 *
 * 提供登录锁定检测、失败计数原子递增、CSRF Token 生命周期管理
 */
@Injectable()
export class AuthSecurityService {
  private readonly logger = new Logger(AuthSecurityService.name);

  /**
   * 内存登录失败计数器（Redis 不可用时的后备方案）
   * key: username, value: { count, expiresAt }
   */
  private memoryFailCounts = new Map<
    string,
    { count: number; expiresAt: number }
  >();

  /**
   * 预先生成的有效 bcrypt hash，用于 Timing Attack 防护（60字符标准格式）
   * 使用 getter 懒加载，避免类加载时 bcrypt 尚未初始化的问题（如测试 mock 场景）
   */
  private static _dummyBcryptHash: string;
  private static get DUMMY_BCRYPT_HASH(): string {
    if (!AuthSecurityService._dummyBcryptHash) {
      AuthSecurityService._dummyBcryptHash = bcrypt.hashSync(
        "dummy-for-timing-attack-prevention",
        10,
      );
    }
    return AuthSecurityService._dummyBcryptHash;
  }

  constructor(private readonly redis: RedisService) {}

  // ===================================================================
  // Timing Attack 防护
  // ===================================================================

  /**
   * 获取预生成的 dummy bcrypt hash（用于 Timing Attack 防护）
   *
   * 当用户不存在时，调用方应与 dummy hash 进行 bcrypt.compare，
   * 使存在/不存在用户的路径保持一致的执行时间，防止攻击者通过
   * 响应时间差枚举有效用户名。
   */
  getDummyHash(): string {
    return AuthSecurityService.DUMMY_BCRYPT_HASH;
  }

  // ===================================================================
  // 登录失败追踪与账号锁定
  // ===================================================================

  /**
   * 获取登录失败计数器的 Redis key
   *
   * 按「用户名 + IP」隔离，避免攻击者从任意 IP 失败登录后
   * 锁定其他用户正常使用的账号（定向锁号 DoS）。
   *
   * @param username - 用户名
   * @param ip - 客户端 IP（缺失时使用 unknown）
   * @returns Redis key 字符串
   */
  getFailKey(username: string, ip?: string): string {
    const normalized = username.trim().toLowerCase();
    return `auth:fail:${normalized}:${ip || "unknown"}`;
  }

  /**
   * 获取账号维度的失败计数 key
   *
   * 与「用户名 + IP」桶并存，用于拦截轮换 IP 的分布式撞库。
   */
  getAccountFailKey(username: string): string {
    return `auth:fail:account:${username.trim().toLowerCase()}`;
  }

  /** 读取单个失败计数（Redis 优先，异常时读取内存后备） */
  private async readFailCount(key: string): Promise<number> {
    try {
      const cached = await this.redis.get(key);
      return cached ? parseInt(cached, 10) : 0;
    } catch {
      const memEntry = this.memoryFailCounts.get(key);
      if (memEntry && memEntry.expiresAt > Date.now()) {
        return memEntry.count;
      }
      this.memoryFailCounts.delete(key);
      return 0;
    }
  }

  /**
   * 检查账号是否被锁定
   *
   * 同时检查「用户名 + IP」与账号维度计数器。
   * 账号维度阈值更宽，只作为分布式撞库的兜底，降低定向锁号 DoS 风险。
   *
   * @param username - 用户名
   * @throws UnauthorizedException 任一维度达到阈值时抛出
   */
  async checkLoginLocked(username: string, ip?: string): Promise<void> {
    const failKey = this.getFailKey(username, ip);
    const accountKey = this.getAccountFailKey(username);

    let failCount = 0;
    let accountFailCount = 0;
    try {
      const [ipValue, accountValue] = await Promise.all([
        this.redis.get(failKey),
        this.redis.get(accountKey),
      ]);
      failCount = ipValue ? parseInt(ipValue, 10) : 0;
      accountFailCount = accountValue ? parseInt(accountValue, 10) : 0;
    } catch {
      // Redis 不可用时逐个读取内存后备计数器
      failCount = await this.readFailCount(failKey);
      accountFailCount = await this.readFailCount(accountKey);
    }

    if (accountFailCount >= MAX_ACCOUNT_LOGIN_ATTEMPTS) {
      // 账号维度触发说明可能存在分布式撞库/口令喷洒，记录告警日志
      this.logger.warn(
        `账号级登录锁定触发: ${username.trim().toLowerCase()} (${accountFailCount} 次)`,
      );
    }
    if (
      failCount >= MAX_LOGIN_ATTEMPTS ||
      accountFailCount >= MAX_ACCOUNT_LOGIN_ATTEMPTS
    ) {
      throw new UnauthorizedException({ code: ERROR_CODES.AUTH_ACCOUNT_LOCKED, message: "登录失败次数过多，请稍后重试" });
    }
  }

  /**
   * 原子递增登录失败计数
   *
   * 使用 Lua 脚本保证 INCR + EXPIRE 的原子性，
   * 避免并发请求下的竞态条件。
   * Redis 不可用时降级到内存计数器。
   *
   * @param failKey - 由 getFailKey() 生成的 Redis key
   */
  async incrementLoginFailCount(failKey: string): Promise<void> {
    await this.incrementFailKey(failKey, LOGIN_LOCKOUT_TTL);
  }

  /**
   * 递增账号维度失败计数
   *
   * @param accountKey - 由 getAccountFailKey() 生成的 Redis key
   */
  async incrementAccountFailCount(accountKey: string): Promise<void> {
    await this.incrementFailKey(accountKey, ACCOUNT_LOCKOUT_TTL);
  }

  /** 原子递增单个失败计数 key，并设置对应 TTL */
  private async incrementFailKey(
    key: string,
    ttlSeconds: number,
  ): Promise<void> {
    try {
      await this.redis.getClient().eval(
        `local count = redis.call('INCR', KEYS[1])
         if count == 1 then
           redis.call('EXPIRE', KEYS[1], ARGV[1])
         end
         return count`,
        1,
        key,
        String(ttlSeconds),
      );
    } catch {
      // Redis 不可用时使用内存计数器作为后备
      this.pruneMemoryFailCounts();
      const existing = this.memoryFailCounts.get(key);
      const count =
        existing && existing.expiresAt > Date.now() ? existing.count + 1 : 1;
      this.memoryFailCounts.set(key, {
        count,
        expiresAt: Date.now() + ttlSeconds * 1000,
      });
    }
  }

  /**
   * 登录成功时原子清除失败计数
   *
   * 使用 Lua 脚本保证读取+条件删除的原子性。
   * 仅当 failCount < MAX_LOGIN_ATTEMPTS 时清除，
   * 避免清除并发请求刚触发的锁定。
   *
   * @param failKey - 由 getFailKey() 生成的 Redis key
   */
  async clearLoginFailures(
    failKey: string,
    maxAttempts = MAX_LOGIN_ATTEMPTS,
  ): Promise<void> {
    try {
      await this.redis.getClient().eval(
        `local count = redis.call('GET', KEYS[1])
         if count and tonumber(count) < ${maxAttempts} then
           redis.call('DEL', KEYS[1])
         end
         return count`,
        1,
        failKey,
      );
    } catch {
      // Redis 不可用时仍需清除内存后备计数，避免成功登录后仍被锁定
      this.memoryFailCounts.delete(failKey);
    }
  }

  /** 登录成功时清除账号维度失败计数 */
  async clearAccountFailures(accountKey: string): Promise<void> {
    await this.clearLoginFailures(accountKey, MAX_ACCOUNT_LOGIN_ATTEMPTS);
  }

  /**
   * 解除指定用户名的登录锁定
   *
   * 删除账号维度计数与所有「用户名 + IP」桶。用于管理员在确认是定向
   * 锁号或误锁后恢复账号（否则锁定期内正确密码也会被拒绝）。
   *
   * @param username - 用户名（大小写与空白不敏感）
   * @returns 实际清理的计数键数量
   */
  async unlockAccount(username: string): Promise<number> {
    const normalized = username.trim().toLowerCase();
    if (!normalized) return 0;

    // 用户名可能包含 * ? [ ] \ 等 Redis glob 字符；不转义会把 SCAN 模式
    // 扩大成通配符，误删其他用户的失败计数桶。
    const escaped = normalized.replace(/[*?[\]\\]/g, "\\$&");

    const keys: string[] = [];
    try {
      const stream = this.redis
        .getClient()
        .scanStream({ match: `auth:fail:${escaped}:*`, count: 100 });
      for await (const batch of stream) {
        for (const key of batch as string[]) keys.push(key);
      }
    } catch (error) {
      this.logger.warn(
        `扫描登录失败计数失败（${normalized}）: ${(error as Error).message}`,
      );
    }
    keys.push(this.getAccountFailKey(normalized));

    let cleared = 0;
    for (const key of keys) {
      try {
        await this.redis.del(key);
        cleared += 1;
      } catch {
        // 单个 key 删除失败不影响其余
      }
      this.memoryFailCounts.delete(key);
    }
    return cleared;
  }

  /** 清理过期内存计数，并限制最大条目数，避免大量随机用户名造成内存增长 */
  private pruneMemoryFailCounts() {
    const now = Date.now();
    for (const [key, value] of this.memoryFailCounts) {
      if (value.expiresAt <= now) this.memoryFailCounts.delete(key);
    }
    if (this.memoryFailCounts.size >= 10_000) {
      const oldestKey = this.memoryFailCounts.keys().next().value;
      if (oldestKey) this.memoryFailCounts.delete(oldestKey);
    }
  }

  // ===================================================================
  // CSRF Token 管理
  // ===================================================================

  /**
   * 生成 CSRF Token 并存储到 Redis
   *
   * 使用 crypto.randomBytes 生成 64 位十六进制随机字符串。
   * 存储到 Redis 后供 refresh 流程的增强校验使用。
   *
   * 必须 await 写入：单进程单连接下 ioredis 按序执行，SET 会排在后续 GET
   * 之前；但多实例部署时登录落在 A、紧接着的 refresh 落在 B，B 的 GET 可能
   * 先于 A 的 SET 到达 Redis，validateRefreshCsrf 会读不到值而降级为
   * double-submit 并打出误导性告警。await 把「依赖连接顺序」变成
   * 「返回响应前已写入」，代价只有一次往返。
   *
   * @param userId - 用户ID，用于 Redis key 关联
   * @param jti - Refresh Token 的会话标识；同一用户多会话时必须隔离
   * @returns 生成的 CSRF Token 字符串
   */
  async generateCsrfToken(
    userId?: number | bigint | string,
    jti?: string,
  ): Promise<string> {
    const csrfToken = crypto.randomBytes(32).toString("hex");
    const storageKey = this.getCsrfStorageKey(userId, jti);

    if (storageKey) {
      try {
        await this.redis.set(storageKey, csrfToken, REFRESH_TOKEN_TTL);
      } catch (error) {
        // Redis 写入失败不影响认证流程（降级为基础双重提交校验）
        this.logger.warn(
          `CSRF Token 写入失败，降级为基础 double-submit: ${(error as Error).message}`,
        );
      }
    }

    return csrfToken;
  }

  /**
   * 构造 CSRF Token 的 Redis key
   *
   * 优先按「用户 + 刷新会话 jti」隔离；旧 token 没有 jti 时回退到按用户存储，
   * 兼容升级前签发的 Refresh Token。
   */
  private getCsrfStorageKey(
    userId?: number | bigint | string,
    jti?: string,
  ): string | null {
    if (!userId) return null;
    return jti ? `csrf:${userId}:${jti}` : `csrf:${userId}`;
  }

  /**
   * 验证 Refresh 流程中的 CSRF Token（Redis 增强校验）
   *
   * 在基础的 Cookie vs Header 双重提交校验通过后调用。
   * 从 Redis 读取存储的 CSRF Token 进行比对，防止 XSS 读取
   * Cookie 后构造请求的绕过攻击。
   *
   * Redis 不可用或值不匹配时：
   * - 严格模式：值不匹配时拒绝请求
   * - 降级模式：Redis 不可用时放行，仅依赖基础校验
   *
   * @param userId - 用户ID（字符串）
   * @param csrfToken - 请求携带的 CSRF Token
   * @param jti - Refresh Token 的会话标识，用于匹配对应会话的 CSRF key
   * @throws UnauthorizedException CSRF Token 不匹配时抛出
   */
  async validateRefreshCsrf(
    userId: string,
    csrfToken: string,
    jti?: string,
  ): Promise<void> {
    const storageKey = this.getCsrfStorageKey(userId, jti);
    if (!storageKey) return;

    try {
      const storedCsrf = await this.redis.get(storageKey);
      if (storedCsrf === null) {
        // Redis 无记录时只依赖基础 double-submit，绝不把客户端值写回，
        // 避免攻击者用自己构造的 Token 污染服务端状态。
        this.logger.warn(
          `CSRF 存储缺失，仅校验 Cookie/Header (用户 ${userId}, 会话 ${jti ?? "legacy"})`,
        );
        return;
      }

      const expected = Buffer.from(storedCsrf);
      const actual = Buffer.from(csrfToken);
      if (
        expected.length !== actual.length ||
        !crypto.timingSafeEqual(expected, actual)
      ) {
        this.logger.warn(
          `CSRF Token 不匹配，拒绝请求 (用户 ${userId}, 会话 ${jti ?? "legacy"})`,
        );
        throw new UnauthorizedException({ code: ERROR_CODES.AUTH_CSRF_INVALID, message: "CSRF 验证失败，请重新登录" });
      }
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      // Redis 不可用时降级（基础双重提交校验已在 Controller 层完成）
      this.logger.error(
        `CSRF 增强校验不可用，降级为基础 double-submit (用户 ${userId})`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * 清除 CSRF Token
   *
   * 在用户登出时调用。
   *
   * @param userId - 用户ID
   * @param jti - Refresh Token 的会话标识；传入时同时清除该会话的 CSRF key
   */
  async clearCsrfToken(
    userId: number | bigint | string,
    jti?: string,
  ): Promise<void> {
    try {
      await this.redis.del(`csrf:${userId}`);
      if (jti) {
        await this.redis.del(`csrf:${userId}:${jti}`);
        return;
      }

      // 未指定会话（改密/缺少 refresh cookie 的登出）时清理该用户全部会话 key
      const client = this.redis.getClient();
      const stream = client.scanStream({
        match: `csrf:${userId}:*`,
        count: 100,
      });
      for await (const keys of stream) {
        if (keys.length > 0) {
          await client.del(...(keys as string[]));
        }
      }
    } catch {
      // Redis 操作失败不影响主流程
    }
  }
}

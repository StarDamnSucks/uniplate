/**
 * @file 认证安全服务
 *
 * 负责登录失败追踪、账号锁定、CSRF Token 生成等安全相关功能。
 * 将安全逻辑从 AuthService 剥离，使其专注于编排。
 *
 * 安全机制：
 * - 渐进式登录锁定：MAX_LOGIN_ATTEMPTS 次失败后锁定 LOGIN_LOCKOUT_TTL 秒
 * - 双轨制计数器：Redis（Lua 脚本原子操作）+ 内存 Map 后备
 * - CSRF 双重提交校验（Cookie vs Header）：服务端只生成随机 Token，不保存副本
 * - Timing Attack 防护：用户不存在时仍执行一次 Argon2id 校验
 * - 密码哈希：Argon2id 由原生线程池执行；旧 bcrypt 哈希兼容校验并标记重哈希
 */

import { Injectable, UnauthorizedException, Logger } from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import * as crypto from "crypto";
import { PasswordHasherService, RedisService } from "@uniplate/server-core";
import { ERROR_CODES, REDIS_KEYS } from "@uniplate/contracts";
import type { PasswordHashVerification } from "@uniplate/contracts/server";
import {
  MAX_ACCOUNT_LOGIN_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
} from "./auth.constants";

/**
 * 认证安全服务
 *
 * 提供登录锁定检测、失败计数原子递增、CSRF Token 生成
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

  constructor(
    private readonly redis: RedisService,
    private readonly passwordHasher: PasswordHasherService,
  ) {}

  // ===================================================================
  // Timing Attack 防护
  // ===================================================================

  /**
   * 生成新密码的 Argon2id 哈希
   *
   * @param password - 明文密码
   * @returns PHC 格式哈希
   */
  hashPassword(password: string): Promise<string> {
    return this.passwordHasher.hash(password);
  }

  /**
   * 校验密码哈希
   *
   * 兼容升级前的 bcrypt 哈希（`$2a$` / `$2b$` / `$2y$`）：校验通过后标记
   * `needsRehash`，由登录流程在成功时改写为 Argon2id。bcryptjs 的异步实现
   * 仍会在分块计算时占用主线程，因此该分支只应存在于迁移窗口内。
   *
   * @param password - 明文密码
   * @param storedHash - 数据库中的哈希
   * @returns 校验结果与是否需要重哈希
   */
  async verifyPassword(
    password: string,
    storedHash: string,
  ): Promise<PasswordHashVerification> {
    if (storedHash.startsWith("$2")) {
      const valid = await bcrypt.compare(password, storedHash);
      return {
        valid,
        needsRehash: valid,
      };
    }
    return this.passwordHasher.verify(password, storedHash);
  }

  /**
   * 对 dummy 哈希做一次等时校验（用户不存在时调用）
   *
   * @param password - 明文密码
   */
  verifyDummyPassword(password: string): Promise<void> {
    return this.passwordHasher.verifyDummy(password);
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
    return `${REDIS_KEYS.AUTH_FAIL}${normalized}:${ip || "unknown"}`;
  }

  /**
   * 获取账号维度的失败计数 key
   *
   * 与「用户名 + IP」桶并存，用于拦截轮换 IP 的分布式撞库。
   */
  getAccountFailKey(username: string): string {
    return `${REDIS_KEYS.AUTH_FAIL_ACCOUNT}${username.trim().toLowerCase()}`;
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
   * 原子占用一次登录尝试
   *
   * 先自增再判断，而不是「先读后写」：并发请求各自拿到不同的计数，
   * 超过阈值的请求在 bcrypt 之前就被拒绝，避免并发爆破耗尽 CPU。
   * 计数包含本次尝试；登录成功时由 clearLoginFailures 清除。
   *
   * @param key - 计数器 key（getFailKey / getAccountFailKey）
   * @param ttlSeconds - 计数器有效期
   * @param maxAttempts - 允许的最大失败次数
   * @throws UnauthorizedException 超过阈值时抛出
   */
  async reserveLoginAttempt(
    key: string,
    ttlSeconds: number,
    maxAttempts: number,
  ): Promise<void> {
    const count = await this.incrementFailKey(key, ttlSeconds);
    if (count > maxAttempts) {
      this.logger.warn(`登录尝试超限: ${key} (${count} 次)`);
      throw new UnauthorizedException({
        code: ERROR_CODES.AUTH_ACCOUNT_LOCKED,
        message: "登录失败次数过多，请稍后重试",
      });
    }
  }

  /** 原子递增单个失败计数 key，并设置对应 TTL；返回自增后的计数 */
  private async incrementFailKey(
    key: string,
    ttlSeconds: number,
  ): Promise<number> {
    try {
      const count = await this.redis.getClient().eval(
        `local count = redis.call('INCR', KEYS[1])
         if count == 1 then
           redis.call('EXPIRE', KEYS[1], ARGV[1])
         end
         return count`,
        1,
        key,
        String(ttlSeconds),
      );
      return Number(count);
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
      return count;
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
        .scanStream({
          match: `${REDIS_KEYS.AUTH_FAIL}${escaped}:*`,
          count: 100,
        });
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
  // CSRF Token 生成
  // ===================================================================

  /**
   * 生成 CSRF Token
   *
   * 使用 crypto.randomBytes 生成 64 位十六进制随机字符串。
   * 客户端通过 Cookie / Header double-submit 携带同一个值，服务端不保存副本。
   *
   * @returns 生成的 CSRF Token 字符串
   */
  generateCsrfToken(): string {
    return crypto.randomBytes(32).toString("hex");
  }
}

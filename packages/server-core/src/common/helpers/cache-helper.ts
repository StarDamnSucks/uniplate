/**
 * @file 通用缓存工具
 *
 * 基于 Redis 的 Cache-Aside 模式封装，提供统一的缓存读写接口。
 * 所有 Redis 操作均 try-catch 包裹，Redis 宕机时降级为直接查询数据库。
 *
 * 支持分布式锁机制，防止缓存未命中时的 thundering herd 问题。
 */

import { Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "crypto";
import { RedisService } from "../../infrastructure/redis/redis.service";
import { withTtlJitter } from "../../infrastructure/redis/redis.constants";
import { RedisDegradedLogger } from "../../infrastructure/redis/redis-degraded-logger";

/** BigInt 安全的 JSON 序列化 */
function safeStringify(value: unknown): string {
  const json = JSON.stringify(value, (_key, v) =>
    typeof v === "bigint" ? v.toString() : v,
  );
  return json ?? "";
}

/**
 * 未抢到缓存锁时的最长等待时间上限（毫秒）
 *
 * 若按 `2 × lockTtl` 等待（默认 40s 时为 80s），与 30s 的 API 超时
 * 叠加后余量极小：慢查询期间请求会长时间挂起。这里给等待设上限，
 * 超时后按既有降级路径直接查库（factory），不再无限排队。
 */
export const MAX_LOCK_WAIT_MS = 5000;

/**
 * 分布式锁默认 TTL（秒）
 *
 * PostgreSQL `statement_timeout` 默认 30s（见 prisma.service.ts），
 * 慢查询耗时可能超过锁 TTL。取 30s + 10s 余量，同时持锁期间还会续期，
 * 即使调大 `DB_STATEMENT_TIMEOUT_MS` 也不会让锁提前过期。
 */
export const DEFAULT_CACHE_LOCK_TTL_SECONDS = 40;

/**
 * 计算锁续期间隔（毫秒）
 *
 * 取 TTL 的 1/3：两次续期失败也仍有一次机会，避免锁在 factory 执行期间过期。
 *
 * @param lockTtl - 锁过期时间（秒）
 * @returns 续期间隔毫秒数（非法 TTL 回退到 1 秒）
 */
export function resolveLockRenewIntervalMs(lockTtl: number): number {
  if (!Number.isFinite(lockTtl) || lockTtl <= 0) return 1000;
  return Math.max(100, Math.floor((lockTtl * 1000) / 3));
}

/**
 * 计算缓存锁等待窗口
 *
 * @param lockTtl - 锁过期时间（秒）
 * @returns 最长等待毫秒数（不超过 {@link MAX_LOCK_WAIT_MS}）
 */
export function resolveLockWaitMs(lockTtl: number): number {
  if (!Number.isFinite(lockTtl) || lockTtl <= 0) return MAX_LOCK_WAIT_MS;
  return Math.min(lockTtl * 1000 * 2, MAX_LOCK_WAIT_MS);
}

/**
 * 原子读取「版本号 + 缓存值」的 Lua 脚本
 *
 * 分两次 GET 时，两步之间可能发生失效（版本递增 + 删除缓存）：
 * 先读到的旧版本号会与旧缓存值匹配，从而把已失效的权限继续返回。
 * 在 Redis 内一次完成读取与版本比较，消除该窗口。
 *
 * 返回 `{version, raw}`：raw 为空字符串表示未命中/版本不一致，
 * 由调用方决定回退逻辑。
 */
const READ_VERSIONED_LUA = `
local version = redis.call('GET', KEYS[2]) or '0'
local raw = redis.call('GET', KEYS[1])
if not raw then return {version, ''} end
local ok, parsed = pcall(cjson.decode, raw)
if not ok or type(parsed) ~= 'table' or parsed['__cacheVersion'] ~= version then
  return {version, ''}
end
return {version, raw}
`;

/**
 * 原子续期锁的 Lua 脚本
 *
 * 仅当锁仍由本实例持有时延长 TTL，避免把已过期后被他人抢到的锁续成自己的。
 */
const RENEW_LOCK_LUA = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("expire", KEYS[1], ARGV[2])
  else
    return 0
  end
`;

@Injectable()
export class CacheHelper {
  private readonly logger = new Logger(CacheHelper.name);
  /** Redis 故障期间的降级日志节流器 */
  private readonly redisLog = new RedisDegradedLogger(this.logger);

  constructor(private readonly redis: RedisService) {}

  /**
   * Cache-Aside 模式：先查缓存，缓存未命中则执行 factory 并写入缓存
   *
   * 支持分布式锁机制，防止多个并发请求同时查库（thundering herd）。
   *
   * 注意：无版本号的回写无法抵御「缓存失效后并发请求回填旧值」，
   * 对可能被失效的数据请改用 {@link getOrSetVersioned}。
   *
   * @param key - Redis 缓存 key
   * @param factory - 缓存未命中时的回退函数（通常为数据库查询）
   * @param ttl - 缓存过期时间（秒），不传则不设过期
   * @param lockTtl - 分布式锁过期时间（秒），默认 40 秒，持锁期间自动续期
   * @returns 缓存值或 factory 的返回值
   */
  async getOrSet<T>(
    key: string,
    factory: () => Promise<T>,
    ttl?: number,
    lockTtl = DEFAULT_CACHE_LOCK_TTL_SECONDS,
  ): Promise<T> {
    return this.getOrSetInternal(key, factory, ttl, lockTtl);
  }

  /**
   * 带版本号的 Cache-Aside
   *
   * 读取时校验缓存值中的版本号，回写前用 Lua 再次校验版本键。
   * 若查询期间发生失效（版本号被递增），旧值会被丢弃，避免权限
   * 收紧后仍被并发请求写回并继续生效。
   *
   * @param key - 缓存 key
   * @param versionKey - 版本号 key（失效时递增）
   * @param factory - 缓存未命中时的回退函数
   * @param ttl - 缓存过期时间（秒）
   * @param lockTtl - 分布式锁过期时间（秒），持锁期间自动续期
   */
  async getOrSetVersioned<T>(
    key: string,
    versionKey: string,
    factory: () => Promise<T>,
    ttl?: number,
    lockTtl = DEFAULT_CACHE_LOCK_TTL_SECONDS,
  ): Promise<T> {
    return this.getOrSetInternal(key, factory, ttl, lockTtl, { versionKey });
  }

  /**
   * Cache-Aside 主流程
   *
   * @param versioned - 带版本号的缓存；版本号与缓存值在 Redis 内原子读取
   */
  private async getOrSetInternal<T>(
    key: string,
    factory: () => Promise<T>,
    ttl: number | undefined,
    lockTtl: number,
    versioned?: { versionKey: string },
  ): Promise<T> {
    /**
     * 最近一次原子读到的版本号
     *
     * undefined 表示读不到版本号（Redis 故障或数据损坏）：此时禁止回写，
     * 否则可能在失效之后把旧值写回。
     */
    let version: string | undefined;

    const readCached = async (): Promise<T | undefined> => {
      try {
        if (versioned) {
          const snapshot = await this.readVersionedSnapshot<T>(
            key,
            versioned.versionKey,
          );
          version = snapshot.version;
          this.redisLog.success();
          return snapshot.value;
        }
        const cached = await this.redis.get(key);
        this.redisLog.success();
        if (cached === null) return undefined;
        return JSON.parse(cached) as T;
      } catch (err) {
        if (versioned) version = undefined;
        this.redisLog.failure(`Redis 读取失败，降级查询: ${key}`, err);
        return undefined;
      }
    };

    const cached = await readCached();
    if (cached !== undefined) return cached;
    // 读不到版本号时无法保证回写安全，直接查库且不写缓存
    if (versioned && version === undefined) return await factory();

    // 使用分布式锁防止 thundering herd
    const lockKey = `${key}:lock`;
    // H8: 使用 crypto.randomUUID() 替代 Math.random()，防止锁值被预测
    const lockValue = `${process.pid}:${Date.now()}:${randomUUID()}`;
    const unlockScript = `
      if redis.call("get", KEYS[1]) == ARGV[1] then
        return redis.call("del", KEYS[1])
      else
        return 0
      end
    `;
    const releaseLock = async () => {
      await this.redis
        .getClient()
        .eval(unlockScript, 1, lockKey, lockValue)
        .catch((err: unknown) => {
          this.redisLog.failure(`分布式锁释放失败: ${key}`, err);
        });
    };
    /** 锁是否已丢失（续期时发现锁不再属于本实例） */
    let lockLost = false;
    /** 续期：factory 可能超过锁 TTL（statement_timeout 默认 30s），不续期会失去互斥 */
    const renewLock = async () => {
      try {
        const renewed = await this.redis
          .getClient()
          .eval(RENEW_LOCK_LUA, 1, lockKey, lockValue, String(lockTtl));
        this.redisLog.success();
        // 返回 0 表示锁已过期并被其他请求持有，此时不能再认为互斥成立
        if (Number(renewed) === 0) {
          if (!lockLost) {
            this.logger.warn(
              `分布式锁已丢失（可能已过期被他人持有），本次结果不写回缓存: ${key}`,
            );
          }
          lockLost = true;
        }
      } catch (err) {
        this.redisLog.failure(`分布式锁续期失败: ${key}`, err);
      }
    };

    // 仅将“获取锁”本身视为可降级错误；factory 抛错必须向上传播
    let locked: string | null = null;
    try {
      locked = await this.redis
        .getClient()
        .set(lockKey, lockValue, "EX", lockTtl, "NX");
    } catch (err) {
      this.redisLog.failure(`分布式锁获取失败: ${key}`, err);
      return await factory();
    }
    this.redisLog.success();

    /** 执行 factory 并按版本安全回写（undefined 不写缓存） */
    const runFactory = async (): Promise<T> => {
      const value = await factory();
      // 锁已丢失时写回会覆盖新持锁者刚重建的值，只返回查询结果
      if (value !== undefined && !lockLost) {
        try {
          if (versioned) {
            if (version !== undefined) {
              await this.writeVersioned(
                key,
                versioned.versionKey,
                version,
                value,
                ttl,
              );
            }
          } else {
            await this.redis.set(
              key,
              safeStringify(value),
              withTtlJitter(ttl),
            );
          }
          this.redisLog.success();
        } catch (err) {
          this.redisLog.failure(`Redis 写入失败: ${key}`, err);
        }
      }
      return value;
    };

    /**
     * 持锁执行 factory
     *
     * 持锁期间按 TTL 的 1/3 续期，并在拿到锁后再读一次缓存：
     * 等待锁期间其他请求可能已经回填，无需重复回源。
     */
    const runWithLock = async (): Promise<T> => {
      const renewTimer = setInterval(
        () => void renewLock(),
        resolveLockRenewIntervalMs(lockTtl),
      );
      renewTimer.unref?.();
      try {
        const filled = await readCached();
        if (filled !== undefined) return filled;
        return await runFactory();
      } finally {
        clearInterval(renewTimer);
        await releaseLock();
      }
    };

    if (locked === "OK") {
      // 无论 factory 成功或失败都要释放锁，避免锁一直占满 lockTtl
      return await runWithLock();
    }

    // 未获取到锁，使用指数退避重试；等待上限见 resolveLockWaitMs
    const maxWaitMs = resolveLockWaitMs(lockTtl);
    const deadline = Date.now() + maxWaitMs;
    let attempt = 0;
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      // 指数退避：初始 100ms，逐步增加到 500ms，且不超过剩余等待时间
      const delay = Math.min(100 * Math.pow(1.2, attempt++), 500, remaining);
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      const retried = await readCached();
      if (retried !== undefined) return retried;

      // 持锁方 factory 抛错或进程退出时锁会被释放/过期，
      // 等待方必须能重新抢锁，否则一次 DB 抖动会放大为整段等待。
      try {
        const acquired = await this.redis
          .getClient()
          .set(lockKey, lockValue, "EX", lockTtl, "NX");
        if (acquired === "OK") {
          return await runWithLock();
        }
      } catch {
        // 抢锁失败（Redis 抖动）时继续等待下一轮
      }
    }

    // 重试失败，直接执行查询（降级）
    this.logger.warn(`缓存锁竞争超时（${maxWaitMs}ms），降级查询: ${key}`);
    return await factory();
  }

  /**
   * 原子读取带版本号的缓存
   *
   * @param key - 缓存 key
   * @param versionKey - 版本号 key
   * @returns 当前版本号与命中的值（未命中时 value 为 undefined）
   */
  private async readVersionedSnapshot<T>(
    key: string,
    versionKey: string,
  ): Promise<{ version: string; value?: T }> {
    const [version, raw] = (await this.redis
      .getClient()
      .eval(READ_VERSIONED_LUA, 2, key, versionKey)) as [string, string];
    if (!raw) return { version };
    return {
      version,
      value: (JSON.parse(raw) as { value?: T }).value,
    };
  }

  /** 版本号一致时才写入缓存，避免失效后的旧值回写 */
  private async writeVersioned<T>(
    key: string,
    versionKey: string,
    version: string,
    value: T,
    ttl?: number,
  ): Promise<void> {
    const payload = safeStringify({ __cacheVersion: version, value });
    await this.redis.getClient().eval(
      `local current = redis.call('GET', KEYS[2])
       if (current or '0') ~= ARGV[1] then return 0 end
       redis.call('SET', KEYS[1], ARGV[2])
       if ARGV[3] ~= '' then redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3])) end
       return 1`,
      2,
      key,
      versionKey,
      version,
      payload,
      ttl === undefined ? "" : String(withTtlJitter(ttl)),
    );
  }
}

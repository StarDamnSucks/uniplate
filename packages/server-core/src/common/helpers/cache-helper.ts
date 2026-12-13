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
 * 默认 lockTtl=10s 时原先等待 `2 × lockTtl = 20s`，与 30s 的 API 超时
 * 叠加后余量极小：慢查询期间请求会长时间挂起。这里给等待设上限，
 * 超时后按既有降级路径直接查库（factory），不再无限排队。
 */
export const MAX_LOCK_WAIT_MS = 5000;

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

@Injectable()
export class CacheHelper {
  private readonly logger = new Logger(CacheHelper.name);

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
   * @param lockTtl - 分布式锁过期时间（秒），默认 10 秒
   * @returns 缓存值或 factory 的返回值
   */
  async getOrSet<T>(
    key: string,
    factory: () => Promise<T>,
    ttl?: number,
    lockTtl = 10,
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
   * @param lockTtl - 分布式锁过期时间（秒）
   */
  async getOrSetVersioned<T>(
    key: string,
    versionKey: string,
    factory: () => Promise<T>,
    ttl?: number,
    lockTtl = 10,
  ): Promise<T> {
    let version: string;
    try {
      version = (await this.redis.get(versionKey)) ?? "0";
    } catch (err) {
      // 读不到版本号时无法保证回写安全，直接查库且不写缓存
      this.logger.warn(
        `Redis 读取版本失败，跳过缓存: ${versionKey}`,
        (err as Error).message,
      );
      return await factory();
    }
    return this.getOrSetInternal(key, factory, ttl, lockTtl, {
      versionKey,
      version,
    });
  }

  /** 带版本号缓存的值包装 */
  private async getOrSetInternal<T>(
    key: string,
    factory: () => Promise<T>,
    ttl: number | undefined,
    lockTtl: number,
    versioned?: { versionKey: string; version: string },
  ): Promise<T> {
    const readCached = async (): Promise<T | undefined> => {
      try {
        const cached = await this.redis.get(key);
        if (cached === null) return undefined;
        if (!versioned) {
          return JSON.parse(cached) as T;
        }
        const parsed = JSON.parse(cached) as {
          __cacheVersion?: string;
          value?: T;
        };
        // 旧格式或版本不一致的缓存视为未命中
        if (parsed.__cacheVersion !== versioned.version) return undefined;
        return parsed.value;
      } catch (err) {
        this.logger.warn(
          `Redis 读取失败，降级查询: ${key}`,
          (err as Error).message,
        );
        return undefined;
      }
    };

    const cached = await readCached();
    if (cached !== undefined) return cached;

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
        .catch(() => {});
    };

    // 仅将“获取锁”本身视为可降级错误；factory 抛错必须向上传播
    let locked: string | null = null;
    try {
      locked = await this.redis
        .getClient()
        .set(lockKey, lockValue, "EX", lockTtl, "NX");
    } catch (err) {
      this.logger.warn(`分布式锁获取失败: ${key}`, (err as Error).message);
      return await factory();
    }

    /** 执行 factory 并按版本安全回写（undefined 不写缓存） */
    const runFactory = async (): Promise<T> => {
      const value = await factory();
      if (value !== undefined) {
        try {
          if (versioned) {
            await this.writeVersioned(
              key,
              versioned.versionKey,
              versioned.version,
              value,
              ttl,
            );
          } else {
            await this.redis.set(key, safeStringify(value), ttl);
          }
        } catch (err) {
          this.logger.warn(`Redis 写入失败: ${key}`, (err as Error).message);
        }
      }
      return value;
    };

    if (locked === "OK") {
      try {
        return await runFactory();
      } finally {
        // 无论 factory 成功或失败都要释放锁，避免锁一直占满 lockTtl
        await releaseLock();
      }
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
          try {
            return await runFactory();
          } finally {
            await releaseLock();
          }
        }
      } catch {
        // 抢锁失败（Redis 抖动）时继续等待下一轮
      }
    }

    // 重试失败，直接执行查询（降级）
    this.logger.warn(`缓存锁竞争超时（${maxWaitMs}ms），降级查询: ${key}`);
    return await factory();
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
      ttl === undefined ? "" : String(ttl),
    );
  }

  /**
   * 清除指定缓存
   *
   * @param key - Redis 缓存 key
   */
  async invalidate(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn(`Redis 删除失败: ${key}`, (err as Error).message);
    }
  }
}

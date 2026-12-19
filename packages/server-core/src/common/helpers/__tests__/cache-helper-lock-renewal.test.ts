/**
 * @file 缓存分布式锁续期与二次读缓存测试
 *
 * 回归 #22：锁 TTL 固定 10s，而 DB statement_timeout 默认 30s，
 * 慢查询期间锁会提前过期，多个请求同时回源并相互覆盖缓存。
 */
import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CacheHelper,
  DEFAULT_CACHE_LOCK_TTL_SECONDS,
  resolveLockRenewIntervalMs,
} from "../cache-helper";

/**
 * 构造一个有状态的锁模拟
 *
 * `SET NX EX` 按过期时间判断是否抢到锁，`EVAL` 按持有者比较完成续期/释放，
 * 与真实 Redis 的语义一致，从而能验证「锁过期」这类时序问题。
 */
function createLockingRedis() {
  const cache = new Map<string, string>();
  let lock: { value: string; expiresAt: number } | null = null;

  const client = {
    set: vi.fn(
      async (
        _key: string,
        value: string,
        _ex: string,
        ttlSeconds: number,
      ): Promise<"OK" | null> => {
        if (lock && lock.expiresAt > Date.now()) return null;
        lock = { value, expiresAt: Date.now() + ttlSeconds * 1000 };
        return "OK";
      },
    ),
    eval: vi.fn(
      async (
        script: string,
        _numKeys: number,
        _key: string,
        value: string,
        ttlSeconds?: number,
      ): Promise<number> => {
        if (!lock || lock.value !== value) return 0;
        if (lock.expiresAt <= Date.now()) {
          lock = null;
          return 0;
        }
        if (String(script).includes("expire")) {
          lock.expiresAt = Date.now() + Number(ttlSeconds) * 1000;
          return 1;
        }
        lock = null;
        return 1;
      },
    ),
  };

  const redis = {
    get: vi.fn(async (key: string) => cache.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      cache.set(key, value);
    }),
    getClient: () => client,
  };

  return { redis, client };
}

describe("缓存锁默认 TTL 与续期窗口", () => {
  it("默认锁 TTL 应覆盖 statement_timeout（30s）并留余量", () => {
    expect(DEFAULT_CACHE_LOCK_TTL_SECONDS).toBeGreaterThanOrEqual(40);
  });

  it("续期间隔应为 TTL 的三分之一", () => {
    expect(resolveLockRenewIntervalMs(30)).toBe(10_000);
  });

  it("非法 TTL 的续期间隔回退到 1 秒", () => {
    expect(resolveLockRenewIntervalMs(0)).toBe(1000);
    expect(resolveLockRenewIntervalMs(-1)).toBe(1000);
    expect(resolveLockRenewIntervalMs(Number.NaN)).toBe(1000);
  });
});

describe("缓存锁续期", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("factory 超过锁 TTL 时锁应续期，只有一个请求回源", async () => {
    const { redis, client } = createLockingRedis();
    const helper = new CacheHelper(redis as any);

    const slowFactory = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      return { id: 1 };
    });
    const first = helper.getOrSet("slow", slowFactory, 60, 10);

    // 11 秒时若锁没有续期，早已在 10 秒过期，第二个请求会抢到锁再次回源
    await vi.advanceTimersByTimeAsync(11_000);
    const secondFactory = vi.fn(async () => ({ id: 2 }));
    const second = helper.getOrSet("slow", secondFactory, 60, 10);

    await vi.advanceTimersByTimeAsync(15_000);
    const [firstResult, secondResult] = await Promise.all([first, second]);

    expect(firstResult).toEqual({ id: 1 });
    expect(secondResult).toEqual({ id: 1 });
    expect(slowFactory).toHaveBeenCalledTimes(1);
    expect(secondFactory).not.toHaveBeenCalled();

    // 释放锁仍用 Lua 比较持有者，避免误删他人的锁
    const unlockCall = client.eval.mock.calls.find(([script]) =>
      String(script).includes("del"),
    );
    expect(unlockCall?.[0]).toContain('redis.call("get", KEYS[1]) == ARGV[1]');
  });

  it("锁释放后应停止续期", async () => {
    const { redis, client } = createLockingRedis();
    const helper = new CacheHelper(redis as any);

    const factory = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return "value";
    });
    const running = helper.getOrSet("key", factory, 60, 3);

    await vi.advanceTimersByTimeAsync(1_000);
    await running;

    const renewCount = () =>
      client.eval.mock.calls.filter(([script]) =>
        String(script).includes("expire"),
      ).length;
    const afterRelease = renewCount();
    expect(afterRelease).toBeGreaterThan(0);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(renewCount()).toBe(afterRelease);
  });

  // 回归 #215：锁因 GC 停顿/事件循环阻塞而过期并被他人抢到后，
  // 续期 Lua 返回 0，本实例不能再用自己的查询结果覆盖新持锁者的缓存。
  it("续期返回 0（锁已被他人持有）时不应写回缓存", async () => {
    const { redis, client } = createLockingRedis();
    // 续期脚本恒返回 0：等价于锁已过期并被其他请求抢到
    client.eval.mockImplementation(
      async (
        script: string,
        _numKeys: number,
        _key: string,
        _value: string,
        _ttlSeconds?: number,
      ): Promise<number> => (String(script).includes("expire") ? 0 : 1),
    );
    const helper = new CacheHelper(redis as any);
    const factory = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      return { id: 1 };
    });

    const running = helper.getOrSet("lost-lock", factory, 60, 3);
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await running;

    // 查询结果仍返回给调用方，但不得写缓存
    expect(result).toEqual({ id: 1 });
    expect(redis.set).not.toHaveBeenCalled();
  });
});

describe("抢到锁后二次读缓存", () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("首次读取未命中、抢锁期间已被其他请求回填时应直接返回缓存", async () => {
    let reads = 0;
    const redis = {
      get: vi.fn(async () => {
        reads++;
        return reads === 1 ? null : JSON.stringify({ id: 9 });
      }),
      set: vi.fn().mockResolvedValue(undefined),
      getClient: () => ({
        set: vi.fn().mockResolvedValue("OK"),
        eval: vi.fn().mockResolvedValue(1),
      }),
    };
    const helper = new CacheHelper(redis as any);
    const factory = vi.fn().mockResolvedValue({ id: 1 });

    const result = await helper.getOrSet("key", factory, 60);

    expect(result).toEqual({ id: 9 });
    expect(factory).not.toHaveBeenCalled();
  });
});

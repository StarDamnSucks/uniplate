import { describe, expect, it, vi } from "vitest";
import { REDIS_KEYS } from "@uniplate/contracts";
import { LogRetentionStateStore } from "../log-retention-state";

/** 最小内存 Redis：实现状态读写、SET NX EX 与比较删除 Lua */
function createMemoryRedis() {
  const store = new Map<string, string>();
  const client = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      const nx = args.includes("NX");
      if (nx && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    }),
    eval: vi.fn(
      async (
        _script: string,
        _numKeys: number,
        key: string,
        token: string,
      ) => {
        if (store.get(key) === token) {
          store.delete(key);
          return 1;
        }
        return 0;
      },
    ),
  };
  return {
    store,
    client,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    getClient: () => client,
  };
}

describe("LogRetentionStateStore", () => {
  it("状态保存与读取应往返一致", async () => {
    const redis = createMemoryRedis();
    const stateStore = new LogRetentionStateStore(redis as never);

    await stateStore.save({
      version: 1,
      lastSuccessWindow: "2026-12-21",
      lastSuccessAtMs: 1_700_000_000_000,
      lastFailureWindow: "2026-12-20",
      lastFailureAtMs: 1_699_000_000_000,
      lastFailureMessage: "db down",
    });

    expect(redis.set).toHaveBeenCalledWith(
      REDIS_KEYS.LOG_RETENTION_STATE,
      expect.stringContaining("2026-12-21"),
    );
    await expect(stateStore.load()).resolves.toEqual({
      version: 1,
      lastSuccessWindow: "2026-12-21",
      lastSuccessAtMs: 1_700_000_000_000,
      lastFailureWindow: "2026-12-20",
      lastFailureAtMs: 1_699_000_000_000,
      lastFailureMessage: "db down",
    });
  });

  it("缺少状态、内容损坏或字段非法时应按无历史状态处理", async () => {
    const redis = createMemoryRedis();
    const stateStore = new LogRetentionStateStore(redis as never);

    await expect(stateStore.load()).resolves.toBeNull();

    redis.store.set(REDIS_KEYS.LOG_RETENTION_STATE, "{not-json");
    await expect(stateStore.load()).resolves.toBeNull();

    redis.store.set(
      REDIS_KEYS.LOG_RETENTION_STATE,
      JSON.stringify({ lastSuccessWindow: "2026/12/21", lastSuccessAtMs: 1 }),
    );
    await expect(stateStore.load()).resolves.toBeNull();
  });

  it("同一窗口只能被一个实例抢占，释放后可重新抢占", async () => {
    const redis = createMemoryRedis();
    const stateStore = new LogRetentionStateStore(redis as never);

    const first = await stateStore.claimWindow("2026-12-21");
    const second = await stateStore.claimWindow("2026-12-21");

    expect(first.claimed).toBe(true);
    expect(first.token).toEqual(expect.any(String));
    expect(second).toEqual({ claimed: false, token: null });
    expect(redis.store.has("log:retention:claim:2026-12-21")).toBe(true);

    // 错误的 token 不能释放他人的窗口
    await stateStore.releaseClaim("2026-12-21", "someone-else");
    expect((await stateStore.claimWindow("2026-12-21")).claimed).toBe(false);

    await stateStore.releaseClaim("2026-12-21", first.token);
    const retried = await stateStore.claimWindow("2026-12-21");
    expect(retried.claimed).toBe(true);
  });

  it("不同窗口的抢占互不影响", async () => {
    const redis = createMemoryRedis();
    const stateStore = new LogRetentionStateStore(redis as never);

    expect((await stateStore.claimWindow("2026-12-20")).claimed).toBe(true);
    expect((await stateStore.claimWindow("2026-12-21")).claimed).toBe(true);
  });

  it("Redis 故障时读取返回空、保存静默失败、抢占降级放行且不持有 token", async () => {
    const error = new Error("redis down");
    const redis = {
      get: vi.fn().mockRejectedValue(error),
      set: vi.fn().mockRejectedValue(error),
      getClient: () => ({
        set: vi.fn().mockRejectedValue(error),
        eval: vi.fn().mockRejectedValue(error),
      }),
    };
    const stateStore = new LogRetentionStateStore(redis as never);

    await expect(stateStore.load()).resolves.toBeNull();
    await expect(
      stateStore.save({
        version: 1,
        lastSuccessWindow: "2026-12-21",
        lastSuccessAtMs: 1,
      }),
    ).resolves.toBeUndefined();
    await expect(stateStore.claimWindow("2026-12-21")).resolves.toEqual({
      claimed: true,
      token: null,
    });
    await expect(
      stateStore.releaseClaim("2026-12-21", null),
    ).resolves.toBeUndefined();
  });
});

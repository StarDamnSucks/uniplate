/**
 * @file 跨标签页刷新锁测试
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  LEASE_TTL_MS,
  REFRESH_LOCK_TIMEOUT_MS,
  RefreshLockTimeoutError,
  withRefreshLock,
} from "../refresh-lock";
import { API_TIMEOUT_MS } from "@/services/api";

/** 内存版 localStorage，测试环境（node）默认没有该全局 */
function createStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
  };
}

describe("withRefreshLock", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("localStorage 租约 TTL 应覆盖 axios 超时", () => {
    expect(LEASE_TTL_MS).toBeGreaterThan(API_TIMEOUT_MS);
  });

  it("支持 navigator.locks 时应通过命名锁串行执行", async () => {
    const request = vi.fn(
      (
        _name: string,
        _options: { signal: AbortSignal },
        fn: () => Promise<unknown>,
      ) => fn(),
    );
    vi.stubGlobal("navigator", { locks: { request } });

    const result = await withRefreshLock(async () => "ok");

    expect(result).toBe("ok");
    expect(request).toHaveBeenCalledWith(
      "uniplate-auth-refresh",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.any(Function),
    );
  });

  it("不支持 navigator.locks 时可接管过期租约", async () => {
    vi.stubGlobal("navigator", {});
    localStorage.setItem(
      "uniplate-auth-refresh-lock",
      `other:${Date.now() - 1}`,
    );

    await expect(withRefreshLock(async () => "ok")).resolves.toBe("ok");
    // 任务完成后应释放自己的租约
    expect(localStorage.getItem("uniplate-auth-refresh-lock")).toBeNull();
  });

  it("租约被长期持有时等待超时应抛 RefreshLockTimeoutError", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});
    localStorage.setItem(
      "uniplate-auth-refresh-lock",
      `other:${Date.now() + 60_000}`,
    );

    const promise = withRefreshLock(async () => "ok");
    const expectation = expect(promise).rejects.toBeInstanceOf(
      RefreshLockTimeoutError,
    );
    await vi.advanceTimersByTimeAsync(REFRESH_LOCK_TIMEOUT_MS + 200);

    await expectation;
  });

  it("存储不可用时 401 应延迟重试一次", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage blocked");
      },
      removeItem: () => {},
      clear: () => {},
    });
    const task = vi
      .fn()
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValueOnce("ok");

    const promise = withRefreshLock(task);
    await vi.advanceTimersByTimeAsync(350);

    await expect(promise).resolves.toBe("ok");
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("等待锁超时应中止而不是永久挂起", async () => {
    vi.useFakeTimers();
    const request = vi.fn(
      (
        _name: string,
        options: { signal: AbortSignal },
        _fn: () => Promise<unknown>,
      ) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    vi.stubGlobal("navigator", { locks: { request } });

    const promise = withRefreshLock(async () => "ok");
    const expectation = expect(promise).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(REFRESH_LOCK_TIMEOUT_MS + 1);

    await expectation;
  });
});

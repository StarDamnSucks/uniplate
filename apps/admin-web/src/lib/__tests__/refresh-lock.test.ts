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

  it("两个标签页同时读到空闲租约时只有一个进入临界区（#54）", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});

    // 前两次读取都返回 null：复现 A 读空、B 读空、A 写、B 写的交错顺序
    const store = new Map<string, string>();
    let nullReads = 2;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (key === "uniplate-auth-refresh-lock" && nullReads > 0) {
          nullReads -= 1;
          return null;
        }
        return store.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
    });

    let running = 0;
    let maxRunning = 0;
    const createTask = (tag: string) => async () => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((resolve) => setTimeout(resolve, 50));
      running -= 1;
      return tag;
    };

    const first = withRefreshLock(createTask("a"), 5_000);
    const second = withRefreshLock(createTask("b"), 5_000);
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(first).resolves.toBe("a");
    await expect(second).resolves.toBe("b");
    // 旧实现「读 → 写 → 立即再读」会让两个标签页同时进入临界区
    expect(maxRunning).toBe(1);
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

  it("RefreshLockTimeoutError 暴露可识别的 reason、message 与 name", () => {
    const error = new RefreshLockTimeoutError();

    expect(error).toBeInstanceOf(DOMException);
    expect(error.name).toBe("AbortError");
    expect(error.message).toBe("refresh lock timeout");
    expect(error.reason).toBe("REFRESH_LOCK_TIMEOUT");
  });

  it("navigator 不存在时退化为 localStorage 租约锁", async () => {
    vi.stubGlobal("navigator", undefined);

    await expect(withRefreshLock(async () => "ok")).resolves.toBe("ok");
    expect(localStorage.getItem("uniplate-auth-refresh-lock")).toBeNull();
  });

  it("拿到 Web Lock 后应清除等待计时器，长任务不会因等锁超时被中止", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let finishTask!: (value: string) => void;
    const request = vi.fn(
      (
        _name: string,
        options: { signal: AbortSignal },
        fn: () => Promise<unknown>,
      ) => {
        signal = options.signal;
        return fn();
      },
    );
    vi.stubGlobal("navigator", { locks: { request } });
    const task = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finishTask = resolve;
        }),
    );

    const promise = withRefreshLock(task, 1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(task).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(signal?.aborted).toBe(false);

    finishTask("ok");
    await expect(promise).resolves.toBe("ok");
  });

  it("获取租约前的稳定窗口为基础值加随机抖动", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});
    // 抖动 = floor(0.5 * 60) = 30ms，总稳定窗口 90ms
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    let started = false;

    const promise = withRefreshLock(async () => {
      started = true;
      return "ok";
    }, 1_000);

    await vi.advanceTimersByTimeAsync(89);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toBe(true);
    await expect(promise).resolves.toBe("ok");
  });

  it("等待他人租约时按剩余过期时间轮询而不是固定等待", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    localStorage.setItem("uniplate-auth-refresh-lock", "other:1020:1");
    let startedAt: number | undefined;

    const promise = withRefreshLock(async () => {
      startedAt = Date.now();
      return "ok";
    }, 500);

    await vi.advanceTimersByTimeAsync(85);
    // 20ms 等待过期 + 60ms 稳定窗口
    expect(startedAt).toBe(1080);
    await expect(promise).resolves.toBe("ok");
  });

  it("写入租约的过期时间为当前时间加 TTL，fence 在时钟回拨时仍保持递增", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    // 已有更高 fence 的过期租约（模拟时钟回拨）
    localStorage.setItem("uniplate-auth-refresh-lock", "old:500:5000");
    let leaseDuringTask: string | null = null;

    const promise = withRefreshLock(async () => {
      leaseDuringTask = localStorage.getItem("uniplate-auth-refresh-lock");
      return "ok";
    }, 5_000);

    await vi.advanceTimersByTimeAsync(200);
    await expect(promise).resolves.toBe("ok");

    const parts = leaseDuringTask!.split(":");
    expect(parts).toHaveLength(3);
    expect(parts[1]).toBe(String(1_000 + LEASE_TTL_MS));
    expect(parts[2]).toBe("5001");
  });

  it.each([
    ["空 owner", ":123456"],
    ["过期时间不是数字", "other:not-a-number:1"],
    ["缺少分段", "invalid"],
  ])("损坏的租约（%s）视为空闲并可正常获取", async (_label, raw) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    localStorage.setItem("uniplate-auth-refresh-lock", raw);

    const promise = withRefreshLock(async () => "ok", 500);
    await vi.advanceTimersByTimeAsync(700);

    await expect(promise).resolves.toBe("ok");
    expect(localStorage.getItem("uniplate-auth-refresh-lock")).toBeNull();
  });

  it("任务结束后租约已被他人接管时不应删除对方租约", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);

    const promise = withRefreshLock(async () => {
      // fence 与本次持有者相同，只有 owner 不同：验证只释放自己的租约
      localStorage.setItem("uniplate-auth-refresh-lock", "other:999999:1000");
      return "ok";
    }, 1_000);

    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBe("ok");
    expect(localStorage.getItem("uniplate-auth-refresh-lock")).toBe(
      "other:999999:1000",
    );
  });

  it("等待超时应恰好在 deadline 抛出，而不是多等一轮", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    localStorage.setItem("uniplate-auth-refresh-lock", "other:999999:1");
    let caught: unknown;

    const promise = withRefreshLock(async () => "ok", 100).catch(
      (error: unknown) => {
        caught = error;
        return "caught";
      },
    );

    await vi.advanceTimersByTimeAsync(100);
    expect(caught).toBeInstanceOf(RefreshLockTimeoutError);
    await expect(promise).resolves.toBe("caught");
  });

  it("任务结束后租约已被同 owner 的更高 fence 接管时不应删除", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    let overwritten = "";

    const promise = withRefreshLock(async () => {
      const current = localStorage.getItem("uniplate-auth-refresh-lock")!;
      const [owner, expires, fence] = current.split(":");
      overwritten = `${owner}:${expires}:${Number(fence) + 1}`;
      localStorage.setItem("uniplate-auth-refresh-lock", overwritten);
      return "ok";
    }, 5_000);

    await vi.advanceTimersByTimeAsync(100);
    await expect(promise).resolves.toBe("ok");
    expect(localStorage.getItem("uniplate-auth-refresh-lock")).toBe(
      overwritten,
    );
  });

  it("二次校验时租约被清空应重试而不是进入临界区或抛错", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    const store = new Map<string, string>();
    let nullReads = 2; // 首次读空 + 写入后的确认读又被清空
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (key === "uniplate-auth-refresh-lock" && nullReads > 0) {
          nullReads -= 1;
          return null;
        }
        return store.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
    });
    let started = false;

    const promise = withRefreshLock(async () => {
      started = true;
      return "ok";
    }, 1_000);

    await vi.advanceTimersByTimeAsync(70);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(60);
    expect(started).toBe(true);
    await expect(promise).resolves.toBe("ok");
  });

  it("二次校验时 fence 不一致应重试而不是进入临界区", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000));
    vi.stubGlobal("navigator", {});
    vi.spyOn(Math, "random").mockReturnValue(0);
    const store = new Map<string, string>();
    let readCount = 0;
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (key !== "uniplate-auth-refresh-lock") {
          return store.get(key) ?? null;
        }
        readCount += 1;
        const value = store.get(key) ?? null;
        if (readCount === 2 && value) {
          const [owner, expires, fence] = value.split(":");
          return `${owner}:${expires}:${Number(fence) + 1}`;
        }
        return value;
      },
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
    });
    let started = false;

    const promise = withRefreshLock(async () => {
      started = true;
      return "ok";
    }, 1_000);

    await vi.advanceTimersByTimeAsync(70);
    expect(started).toBe(false);
    await vi.advanceTimersByTimeAsync(70);
    expect(started).toBe(true);
    await expect(promise).resolves.toBe("ok");
  });

  it("存储不可用时 403 也应延迟重试一次", async () => {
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
      .mockRejectedValueOnce({ response: { status: 403 } })
      .mockResolvedValueOnce("ok");

    const promise = withRefreshLock(task);
    await vi.advanceTimersByTimeAsync(350);

    await expect(promise).resolves.toBe("ok");
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("存储不可用时非 401/403 错误直接抛出且不重试", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage blocked");
      },
      removeItem: () => {},
      clear: () => {},
    });
    const error = new Error("boom");
    const task = vi.fn().mockRejectedValueOnce(error);

    await expect(withRefreshLock(task)).rejects.toBe(error);
    expect(task).toHaveBeenCalledTimes(1);
  });

  it("存储不可用时非对象错误原样抛出", async () => {
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new Error("storage blocked");
      },
      removeItem: () => {},
      clear: () => {},
    });
    const rejection: unknown = null;
    const task = vi.fn().mockRejectedValueOnce(rejection);

    await expect(withRefreshLock(task)).rejects.toBeNull();
  });

  it("removeItem 抛错时视为存储不可用并走降级重试", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", {});
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {
        throw new Error("storage blocked");
      },
      clear: () => {},
    });
    const task = vi
      .fn()
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValueOnce("ok");

    const promise = withRefreshLock(task);
    await vi.advanceTimersByTimeAsync(REFRESH_LOCK_TIMEOUT_MS + 500);

    await expect(promise).resolves.toBe("ok");
    expect(task).toHaveBeenCalledTimes(2);
  });
});

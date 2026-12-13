import { describe, expect, it, vi } from "vitest";

import { RefreshQueue } from "../refresh-queue";

describe("RefreshQueue", () => {
  it("同一时间只允许一个刷新任务", () => {
    const queue = new RefreshQueue();
    expect(queue.start()).toBe(true);
    expect(queue.refreshing).toBe(true);
    expect(queue.start()).toBe(false);
    queue.finish();
    expect(queue.refreshing).toBe(false);
  });

  it("刷新成功应唤醒全部等待请求", () => {
    const queue = new RefreshQueue();
    const first = vi.fn();
    const second = vi.fn();
    queue.enqueue({ resolve: first, reject: vi.fn() });
    queue.enqueue({ resolve: second, reject: vi.fn() });

    queue.resolveAll();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("刷新失败应拒绝全部等待请求并清空队列", () => {
    const queue = new RefreshQueue();
    const reject = vi.fn();
    const error = new Error("refresh failed");
    queue.enqueue({ resolve: vi.fn(), reject });

    queue.rejectAll(error);
    expect(reject).toHaveBeenCalledWith(error);

    // 再次 reject 不应重复调用已清空的等待者
    queue.rejectAll(error);
    expect(reject).toHaveBeenCalledTimes(1);
  });
});

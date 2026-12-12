/**
 * @file 缓存锁等待上限测试
 *
 * 回归：未抢到锁时最长等待 `2 × lockTtl`（默认 20s），与 30s 的
 * API 超时叠加后余量极小，慢查询期间请求会长时间挂起。
 */
import { describe, expect, it } from "vitest";

import { MAX_LOCK_WAIT_MS, resolveLockWaitMs } from "../cache-helper";

describe("resolveLockWaitMs", () => {
  it("默认 lockTtl 下的等待上限不应超过 5 秒", () => {
    expect(resolveLockWaitMs(10)).toBe(MAX_LOCK_WAIT_MS);
    expect(MAX_LOCK_WAIT_MS).toBeLessThanOrEqual(5000);
  });

  it("更小的 lockTtl 仍按其自身窗口等待，不被上限放大", () => {
    expect(resolveLockWaitMs(1)).toBe(2000);
  });

  it("非法或过小的 lockTtl 回退到上限", () => {
    expect(resolveLockWaitMs(0)).toBe(MAX_LOCK_WAIT_MS);
    expect(resolveLockWaitMs(-1)).toBe(MAX_LOCK_WAIT_MS);
    expect(resolveLockWaitMs(Number.NaN)).toBe(MAX_LOCK_WAIT_MS);
  });
});

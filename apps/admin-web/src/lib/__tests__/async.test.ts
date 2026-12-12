/**
 * @file withTimeout 单元测试
 */
import { describe, it, expect, vi } from "vitest";
import { withTimeout } from "../async";

describe("withTimeout", () => {
  it("超时后应 abort 底层请求", async () => {
    let aborted = false;
    const task = (signal: AbortSignal) =>
      new Promise<string>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });

    await expect(withTimeout(task, 10, "timeout")).rejects.toThrow("timeout");
    expect(aborted).toBe(true);
  });

  it("任务在超时前完成时应正常返回", async () => {
    await expect(withTimeout(async () => "ok", 100, "timeout")).resolves.toBe(
      "ok",
    );
  });

  it("仍支持直接传入 Promise", async () => {
    await expect(
      withTimeout(Promise.resolve("ok"), 100, "timeout"),
    ).resolves.toBe("ok");
  });
});

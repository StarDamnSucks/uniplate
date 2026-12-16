/**
 * @file 请求级超时中间件测试
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_CODES } from "@uniplate/contracts";
import { createRequestTimeoutMiddleware } from "../request-timeout.middleware";

describe("createRequestTimeoutMiddleware", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createRes() {
    const listeners = new Map<string, () => void>();
    const res = {
      headersSent: false,
      status: vi.fn(),
      json: vi.fn(),
      destroy: vi.fn(),
      once: vi.fn((event: string, callback: () => void) => {
        listeners.set(event, callback);
        return res;
      }),
    };
    res.status.mockReturnValue(res);
    return { res, listeners };
  }

  it("超时后应返回统一的 503 错误体", () => {
    vi.useFakeTimers();
    const { res } = createRes();
    const middleware = createRequestTimeoutMiddleware(1000);

    middleware({} as never, res as never, vi.fn());
    vi.advanceTimersByTime(1000);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: "请求处理超时，请稍后重试",
      data: null,
    });
  });

  it("响应正常结束时应清理定时器，不再触发超时", () => {
    vi.useFakeTimers();
    const { res, listeners } = createRes();
    const middleware = createRequestTimeoutMiddleware(1000);

    middleware({} as never, res as never, vi.fn());
    listeners.get("finish")?.();
    vi.advanceTimersByTime(5000);

    expect(res.status).not.toHaveBeenCalled();
  });

  it("响应已开始发送时超时应断开连接而不是改写状态码", () => {
    vi.useFakeTimers();
    const { res } = createRes();
    res.headersSent = true;
    const middleware = createRequestTimeoutMiddleware(1000);

    middleware({} as never, res as never, vi.fn());
    vi.advanceTimersByTime(1000);

    expect(res.destroy).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it("timeoutMs 为 0 时应直接放行", () => {
    const { res } = createRes();
    const next = vi.fn();
    const middleware = createRequestTimeoutMiddleware(0);

    middleware({} as never, res as never, next);

    expect(next).toHaveBeenCalled();
    expect(res.once).not.toHaveBeenCalled();
  });
});

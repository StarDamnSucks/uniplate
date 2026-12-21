/**
 * @file Request-Id 中间件测试
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { context, trace, type Span } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { requestContextStore } from "../../request-context";
import { RequestIdMiddleware } from "../request-id.middleware";

describe("RequestIdMiddleware", () => {
  let contextManager: AsyncLocalStorageContextManager;

  beforeAll(() => {
    contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
  });

  afterAll(() => {
    contextManager.disable();
    context.disable();
  });

  const middleware = new RequestIdMiddleware();

  function run(header?: string) {
    const req = { headers: header ? { "x-request-id": header } : {} } as any;
    const res = { setHeader: vi.fn() } as any;
    const next = vi.fn();
    middleware.use(req, res, next);
    return { req, res, next };
  }

  it("合法 Request-Id 应原样保留", () => {
    const { req } = run("client-request_123");
    expect(req.headers["x-request-id"]).toBe("client-request_123");
  });

  it("非法 Request-Id 应替换为 UUID", () => {
    const { req } = run("bad id!<script>");
    expect(req.headers["x-request-id"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it("超长 Request-Id 应替换为 UUID", () => {
    const { req } = run("a".repeat(200));
    expect(req.headers["x-request-id"]).not.toBe("a".repeat(200));
  });

  it("下游异步链路应能从请求上下文读到 Request-Id", () => {
    const req = { headers: { "x-request-id": "trace-me" } } as any;
    const res = { setHeader: vi.fn() } as any;
    let seen: string | undefined;
    const next = vi.fn(() => {
      seen = requestContextStore.getStore()?.requestId;
    });

    middleware.use(req, res, next);

    expect(seen).toBe("trace-me");
    // run() 结束后上下文自动清理，不泄漏到后续请求
    expect(requestContextStore.getStore()).toBeUndefined();
  });

  it("存在活动 span 时把 Request-Id 写入 http.request_id 属性", () => {
    const attributes: Record<string, unknown> = {};
    const span = {
      spanContext: () => ({
        traceId: "0af7651916cd43dd8448eb211c80319c",
        spanId: "b7ad6b7169203331",
        traceFlags: 1,
      }),
      setAttribute: (key: string, value: unknown) => {
        attributes[key] = value;
      },
    } as unknown as Span;

    context.with(trace.setSpan(context.active(), span), () => {
      run("client-request-id");
    });

    expect(attributes["http.request_id"]).toBe("client-request-id");
  });
});

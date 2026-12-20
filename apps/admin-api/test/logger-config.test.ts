import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { createPinoHttpOptions } from "@/config/logger";

describe("createPinoHttpOptions", () => {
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

  it("生产环境使用 info 级别", () => {
    expect(createPinoHttpOptions("production").level).toBe("info");
  });

  it("非生产环境使用 debug 级别", () => {
    expect(createPinoHttpOptions("development").level).toBe("debug");
  });

  it("脱敏 Authorization、Cookie 和 Set-Cookie", () => {
    const options = createPinoHttpOptions("production");

    expect(options.redact).toEqual(
      expect.arrayContaining([
        "req.headers.authorization",
        "req.headers.cookie",
        "res.headers['set-cookie']",
      ]),
    );
  });

  it("脱敏 CSRF 请求头", () => {
    expect(createPinoHttpOptions("production").redact).toEqual(
      expect.arrayContaining(["req.headers['x-csrf-token']"]),
    );
  });

  it("脱敏常见认证类请求头", () => {
    expect(createPinoHttpOptions("production").redact).toEqual(
      expect.arrayContaining([
        "req.headers['proxy-authorization']",
        "req.headers['x-api-key']",
        "req.headers['x-auth-token']",
        "req.headers['x-access-token']",
        "req.headers['x-refresh-token']",
        "req.headers['x-xsrf-token']",
      ]),
    );
  });

  it("请求头按白名单序列化，未知的认证头默认不落盘", () => {
    const options = createPinoHttpOptions("production");
    const serializer = options.serializers?.["req"] as (req: unknown) => {
      headers: Record<string, unknown>;
    };
    const req = {
      id: "req-1",
      method: "GET",
      url: "/sys-users",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "user-agent": "vitest",
        "x-request-id": "req-1",
        authorization: "Bearer secret-token",
        cookie: "session=secret-cookie",
        "x-api-key": "secret-api-key",
        "proxy-authorization": "Basic secret-proxy",
        "x-auth-token": "secret-auth-token",
        "x-custom-auth": "secret-custom",
        referer: "https://example.com/?token=secret-referer",
      },
      socket: { remoteAddress: "127.0.0.1", remotePort: 1234 },
    };

    const serialized = serializer(req);

    expect(serialized.headers).toEqual({
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "vitest",
      "x-request-id": "req-1",
    });
    expect(JSON.stringify(serialized)).not.toContain("secret");
  });

  it("访问日志只记录 path，不落查询串中的 PII", () => {
    const options = createPinoHttpOptions("production");
    const serializer = options.serializers?.["req"] as (req: unknown) => {
      url: string;
    };
    const req = {
      id: "req-1",
      method: "GET",
      url: "/sys-users?email=alice@example.com&username=alice",
      headers: {},
      socket: { remoteAddress: "127.0.0.1", remotePort: 1234 },
    };

    const serialized = serializer(req);

    expect(serialized.url).toBe("/sys-users");
    expect(JSON.stringify(serialized)).not.toContain("alice@example.com");
    expect(JSON.stringify(serialized)).not.toContain("username=alice");
  });

  it("不记录健康检查与指标请求", () => {
    const options = createPinoHttpOptions("production");
    const ignore = (
      options.autoLogging as { ignore?: (req: { url?: string }) => boolean }
    ).ignore;

    expect(ignore?.({ url: "/health" })).toBe(true);
    expect(ignore?.({ url: "/health?verbose=1" })).toBe(true);
    expect(ignore?.({ url: "/health/live" })).toBe(true);
    expect(ignore?.({ url: "/health/ready" })).toBe(true);
    expect(ignore?.({ url: "/metrics" })).toBe(true);
    expect(ignore?.({ url: "/sys-users" })).toBe(false);
  });

  it("复用客户端传入的 X-Request-Id", () => {
    const options = createPinoHttpOptions("production");
    const req = {
      headers: { "x-request-id": "client-request-id" },
    } as any;
    const res = { setHeader: vi.fn() } as any;

    expect(options.genReqId?.(req, res)).toBe("client-request-id");
    expect(res.setHeader).toHaveBeenCalledWith(
      "X-Request-Id",
      "client-request-id",
    );
  });

  it("非法 X-Request-Id 应替换为 UUID", () => {
    const options = createPinoHttpOptions("production");
    const req = {
      headers: { "x-request-id": "bad id\nwith-newline" },
    } as any;
    const res = { setHeader: vi.fn() } as any;

    const requestId = options.genReqId?.(req, res);

    expect(requestId).not.toBe("bad id\nwith-newline");
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.setHeader).toHaveBeenCalledWith("X-Request-Id", requestId);
  });

  it("未传 X-Request-Id 时生成 UUID 并写入响应头", () => {
    const options = createPinoHttpOptions("production");
    const req = { headers: {} } as any;
    const res = { setHeader: vi.fn() } as any;

    const requestId = options.genReqId?.(req, res);

    expect(requestId).toEqual(expect.any(String));
    expect(requestId).not.toBe("");
    expect(res.setHeader).toHaveBeenCalledWith("X-Request-Id", requestId);
  });

  it("无活动 span 时日志 mixin 不增加字段", () => {
    const options = createPinoHttpOptions("production");
    const mixin = options.mixin as unknown as () => Record<string, unknown>;
    expect(mixin()).toEqual({});
  });

  it("有活动 span 时日志 mixin 输出 trace_id 与 span_id", () => {
    const span = trace.wrapSpanContext({
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      traceFlags: 1,
    });
    const options = createPinoHttpOptions("production");
    const mixin = options.mixin as unknown as () => Record<string, unknown>;
    const fields = context.with(trace.setSpan(context.active(), span), () =>
      mixin(),
    );
    expect(fields).toEqual({
      trace_id: "0af7651916cd43dd8448eb211c80319c",
      span_id: "b7ad6b7169203331",
    });
  });
});

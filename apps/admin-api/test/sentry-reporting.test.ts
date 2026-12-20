/**
 * @file 错误聚合上报单元测试
 *
 * 覆盖 DSN 解析、Sentry 事件 Envelope 编码、HTTP transport 与
 * 仅 production 生效的工厂门禁。敏感信息断言基于序列化后的完整事件。
 */

import { describe, expect, it, vi } from "vitest";
import { NOOP_ERROR_REPORTER, type ErrorReport } from "@uniplate/server-core";
import { parseSentryDsn } from "@/config/sentry-dsn";
import { createErrorReporter } from "@/error-reporting/create-error-reporter";
import {
  SentryErrorReporter,
  buildSentryErrorEvent,
  type SentryErrorEvent,
} from "@/error-reporting/sentry-reporter";
import {
  SentryHttpTransport,
  buildSentryEnvelope,
} from "@/error-reporting/sentry-transport";

const DSN = "https://public-key@errors.example.com/42";

/** 构造一份脱敏前的异常上报（用于验证上报器内部兜底脱敏） */
function createReport(): ErrorReport {
  return {
    type: "PrismaClientKnownRequestError",
    message:
      "Invalid `prisma.sysUser.create()` invocation at /app/src/user.ts password=error-secret",
    stack: [
      "PrismaClientKnownRequestError: Invalid password=stack-secret",
      "    at SysUserService.create (/app/src/sys-user.service.ts:42:7)",
      "    at async /app/src/sys-user.controller.ts:18:5",
    ].join("\n"),
    context: {
      statusCode: 500,
      requestId: "req-500",
      route: "/sys-users/:id",
      method: "POST",
      userId: "42",
    },
  };
}

describe("parseSentryDsn", () => {
  it("解析 Sentry/GlitchTip DSN 并生成 Envelope 端点", () => {
    expect(parseSentryDsn(DSN)).toEqual({
      dsn: DSN,
      publicKey: "public-key",
      projectId: "42",
      envelopeUrl: "https://errors.example.com/api/42/envelope/",
    });
  });

  it("保留自托管 Sentry 的路径前缀并允许 http", () => {
    const dsn = "http://key@glitchtip:8000/sentry/7";
    expect(parseSentryDsn(dsn)).toMatchObject({
      publicKey: "key",
      projectId: "7",
      envelopeUrl: "http://glitchtip:8000/sentry/api/7/envelope/",
    });
  });

  it.each([
    "",
    "not-a-url",
    "ftp://key@errors.example.com/42",
    "https://errors.example.com/42",
    "https://key@errors.example.com/",
    "https://key@errors.example.com",
  ])("拒绝非法 DSN：%s", (dsn) => {
    expect(parseSentryDsn(dsn)).toBeUndefined();
  });
});

describe("buildSentryErrorEvent", () => {
  it("生成带环境、release、requestId、route、userId 与堆栈帧的事件", () => {
    const event = buildSentryErrorEvent(createReport(), "staging", "release-1");

    expect(event.environment).toBe("staging");
    expect(event.release).toBe("release-1");
    expect(event.level).toBe("error");
    expect(event.platform).toBe("node");
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(event.tags).toEqual({
      request_id: "req-500",
      route: "/sys-users/:id",
      http_method: "POST",
      status_code: "500",
    });
    expect(event.user).toEqual({ id: "42" });

    const exception = event.exception.values[0]!;
    expect(exception.type).toBe("PrismaClientKnownRequestError");
    expect(exception.value).toContain("password=***");
    expect(exception.value).toContain("<identifier>");
    expect(exception.stacktrace?.frames).toHaveLength(2);
    // Sentry 期望旧帧在前、崩溃点（V8 栈顶）在最后
    expect(exception.stacktrace?.frames[0]).toMatchObject({
      function: "async",
      filename: "<path>",
      lineno: 18,
      colno: 5,
      in_app: true,
    });
    expect(exception.stacktrace?.frames[1]).toMatchObject({
      function: "SysUserService.create",
      filename: "<path>",
      lineno: 42,
      colno: 7,
      in_app: true,
    });

    const serialized = JSON.stringify(event);
    for (const secret of [
      "error-secret",
      "stack-secret",
      "/app/src",
      "sysUser",
      "cookie",
      "authorization",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    // 请求对象、请求体、Cookie、面包屑等一律不进入事件
    expect(event).not.toHaveProperty("request");
    expect(event).not.toHaveProperty("breadcrumbs");
    expect(event).not.toHaveProperty("extra");
    expect(Object.keys(event).sort()).toEqual(
      [
        "event_id",
        "timestamp",
        "platform",
        "level",
        "environment",
        "release",
        "exception",
        "tags",
        "user",
      ].sort(),
    );
  });

  it("没有堆栈/用户/路由时省略对应字段", () => {
    const event = buildSentryErrorEvent(
      {
        type: "Error",
        message: "boom",
        context: { statusCode: 500 },
      },
      "production",
      "release-1",
    );

    expect(event.exception.values[0]).not.toHaveProperty("stacktrace");
    expect(event).not.toHaveProperty("user");
    expect(event.tags).toEqual({ status_code: "500" });
  });
});

describe("SentryErrorReporter", () => {
  it("通过注入的 transport 发送事件", () => {
    const send = vi.fn();
    const reporter = new SentryErrorReporter({
      environment: "production",
      release: "release-1",
      transport: { send },
      logger: { warn: vi.fn() },
    });

    reporter.report(createReport());

    expect(send).toHaveBeenCalledTimes(1);
    const event = send.mock.calls[0]![0] as SentryErrorEvent;
    expect(event.environment).toBe("production");
    expect(event.release).toBe("release-1");
  });

  it("transport 同步抛错或异步拒绝时不影响调用方", async () => {
    const logger = { warn: vi.fn() };
    const syncReporter = new SentryErrorReporter({
      environment: "production",
      release: "release-1",
      transport: {
        send: () => {
          throw new Error("down");
        },
      },
      logger,
    });
    expect(() => syncReporter.report(createReport())).not.toThrow();

    const asyncReporter = new SentryErrorReporter({
      environment: "production",
      release: "release-1",
      transport: { send: vi.fn().mockRejectedValue(new Error("down")) },
      logger,
    });
    expect(() => asyncReporter.report(createReport())).not.toThrow();
    await Promise.resolve();
    expect(logger.warn).toHaveBeenCalled();
  });
});

describe("SentryHttpTransport", () => {
  it("按 Sentry Envelope 协议组装并发送事件", async () => {
    const event = buildSentryErrorEvent(
      createReport(),
      "production",
      "release-1",
    );
    const parsed = parseSentryDsn(DSN)!;
    const envelope = buildSentryEnvelope(event, parsed);

    const lines = envelope.body.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[3]).toBe("");
    const header = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(header).toMatchObject({ event_id: event.event_id, dsn: DSN });
    expect(typeof header["sent_at"]).toBe("string");
    const itemHeader = JSON.parse(lines[1]!) as Record<string, unknown>;
    expect(itemHeader).toEqual({
      type: "event",
      length: Buffer.byteLength(lines[2]!, "utf8"),
      content_type: "application/json",
    });
    expect(JSON.parse(lines[2]!)).toEqual(event);
    expect(envelope.url).toBe("https://errors.example.com/api/42/envelope/");
    expect(envelope.headers).toMatchObject({
      "Content-Type": "application/x-sentry-envelope",
    });
    expect(envelope.headers["X-Sentry-Auth"]).toContain("sentry_version=7");
    expect(envelope.headers["X-Sentry-Auth"]).toContain(
      "sentry_key=public-key",
    );

    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(null, { status: 200 }),
    );
    const transport = new SentryHttpTransport(DSN, {
      fetch: fetchMock as unknown as typeof fetch,
      logger: { warn: vi.fn() },
    });
    await transport.send(event);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(envelope.url);
    expect(init).toMatchObject({
      method: "POST",
      headers: envelope.headers,
    });
    // sent_at 由 transport 在发送时重新生成，校验事件载荷而不是逐字比较时间
    expect(typeof init.body).toBe("string");
    const sentBody = init.body as string;
    expect(sentBody.endsWith("\n")).toBe(true);
    expect(JSON.parse(sentBody.split("\n")[2]!)).toEqual(event);
  });

  it("发送失败时静默降级并节流告警，不抛出异常", async () => {
    const event = buildSentryErrorEvent(
      createReport(),
      "production",
      "release-1",
    );
    const logger = { warn: vi.fn() };
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    const transport = new SentryHttpTransport(DSN, {
      fetch: fetchMock as unknown as typeof fetch,
      logger,
    });

    await expect(transport.send(event)).resolves.toBeUndefined();
    await expect(transport.send(event)).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("非 2xx 响应同样视为发送失败", async () => {
    const event = buildSentryErrorEvent(
      createReport(),
      "production",
      "release-1",
    );
    const logger = { warn: vi.fn() };
    const fetchMock = vi.fn(async () => new Response(null, { status: 500 }));
    const transport = new SentryHttpTransport(DSN, {
      fetch: fetchMock as unknown as typeof fetch,
      logger,
    });

    await transport.send(event);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
});

describe("createErrorReporter", () => {
  it("仅 NODE_ENV=production 且配置 DSN 时启用", () => {
    expect(createErrorReporter({ nodeEnv: "development", dsn: DSN })).toBe(
      NOOP_ERROR_REPORTER,
    );
    expect(createErrorReporter({ nodeEnv: "test", dsn: DSN })).toBe(
      NOOP_ERROR_REPORTER,
    );
    // staging 在本仓库定义为 NODE_ENV=production，不存在独立的 staging 枚举
    expect(createErrorReporter({ nodeEnv: "staging", dsn: DSN })).toBe(
      NOOP_ERROR_REPORTER,
    );
    expect(createErrorReporter({ nodeEnv: "production" })).toBe(
      NOOP_ERROR_REPORTER,
    );
  });

  it("production 下按配置的环境与 release 构造真实上报器", () => {
    const send = vi.fn();
    const reporter = createErrorReporter({
      nodeEnv: "production",
      dsn: DSN,
      environment: "staging",
      release: "release-1",
      transport: { send },
    });

    expect(reporter).toBeInstanceOf(SentryErrorReporter);
    reporter.report(createReport());
    expect(send).toHaveBeenCalledTimes(1);
    const event = send.mock.calls[0]![0] as SentryErrorEvent;
    expect(event.environment).toBe("staging");
    expect(event.release).toBe("release-1");
  });

  it("未显式指定环境与 release 时使用 production / unknown 兜底", () => {
    const send = vi.fn();
    createErrorReporter({
      nodeEnv: "production",
      dsn: DSN,
      transport: { send },
    }).report(createReport());
    const event = send.mock.calls[0]![0] as SentryErrorEvent;
    expect(event.environment).toBe("production");
    expect(event.release).toBe("unknown");
  });
});

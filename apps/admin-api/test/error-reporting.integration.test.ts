/**
 * @file 错误聚合上报集成测试
 *
 * 使用真实 AllExceptionsFilter + Sentry 上报器 + HTTP transport，
 * 将 Envelope 发送到本地 mock ingest 服务，断言 5xx 上报调用发生且
 * payload 只包含脱敏后的白名单字段，不携带 Cookie/Authorization/请求体/查询串。
 */

import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
} from "@nestjs/common";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ERROR_REPORTER } from "@uniplate/server-core";
import { createTestApp } from "./controller/helpers/create-test-app";
import { createErrorReporter } from "@/error-reporting/create-error-reporter";
import type { SentryErrorEvent } from "@/error-reporting/sentry-reporter";

/** 本地 mock ingest 收到的一次 Envelope 请求 */
interface ReceivedEnvelope {
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
  event: SentryErrorEvent & {
    tags?: Record<string, string>;
  };
}

@Controller("error-reporting-test")
class ErrorReportingTestController {
  @Post("boom")
  boom(@Body() _body: { password?: string }) {
    void _body;
    throw new Error(
      "database failed password=error-secret token=message-token",
    );
  }

  @Get("bad-request")
  badRequest() {
    throw new BadRequestException("bad request");
  }

  @Get("mapped")
  mapped() {
    throw Object.assign(new Error("Unique constraint failed"), {
      code: "P2002",
    });
  }
}

describe("错误聚合上报集成", () => {
  let app: INestApplication;
  let ingestServer: Server;
  const received: ReceivedEnvelope[] = [];

  beforeAll(async () => {
    ingestServer = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk: Buffer) => {
        raw += chunk.toString("utf8");
      });
      req.on("end", () => {
        const lines = raw.split("\n");
        const eventLine = lines[2] ?? "{}";
        received.push({
          url: req.url ?? "",
          headers: req.headers,
          body: raw,
          event: JSON.parse(eventLine) as ReceivedEnvelope["event"],
        });
        res.statusCode = 200;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => {
      ingestServer.listen(0, "127.0.0.1", resolve);
    });
    const { port } = ingestServer.address() as AddressInfo;

    const reporter = createErrorReporter({
      nodeEnv: "production",
      dsn: `http://public-key@127.0.0.1:${port}/42`,
      environment: "staging",
      release: "release-test",
    });

    app = await createTestApp({
      controllers: [ErrorReportingTestController],
      providers: [{ provide: ERROR_REPORTER, useValue: reporter }],
    });
  });

  afterAll(async () => {
    await app.close();
    await new Promise<void>((resolve) => {
      ingestServer.close(() => resolve());
      ingestServer.closeAllConnections();
    });
  });

  /** 等待指定 requestId 的上报事件到达（最多 3 秒） */
  async function waitForEvent(requestId: string): Promise<ReceivedEnvelope> {
    const deadline = Date.now() + 3000;
    for (;;) {
      const found = received.find(
        (entry) => entry.event.tags?.["request_id"] === requestId,
      );
      if (found) return found;
      if (Date.now() > deadline) {
        throw new Error(`未收到 request_id=${requestId} 的错误上报`);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  it("500 应通过真实 HTTP Envelope 上报，payload 不含敏感字段", async () => {
    const response = await request(app.getHttpServer())
      .post("/error-reporting-test/boom?token=query-secret")
      .set("X-Request-Id", "req-integration-500")
      .set("Authorization", "Bearer header-secret")
      .set("Cookie", "session=cookie-secret; csrf=csrf-secret")
      .send({ password: "body-secret" })
      .expect(500);

    expect(response.body).toMatchObject({
      code: 10000,
      message: "服务器内部错误",
      data: null,
      requestId: "req-integration-500",
    });

    const entry = await waitForEvent("req-integration-500");
    expect(entry.url).toBe("/api/42/envelope/");
    expect(entry.headers["content-type"]).toBe("application/x-sentry-envelope");
    expect(entry.headers["x-sentry-auth"]).toContain("sentry_version=7");
    expect(entry.headers["x-sentry-auth"]).toContain("sentry_key=public-key");

    expect(entry.event.environment).toBe("staging");
    expect(entry.event.release).toBe("release-test");
    expect(entry.event.user).toEqual({ id: "1" });
    expect(entry.event.tags).toMatchObject({
      request_id: "req-integration-500",
      route: "/error-reporting-test/boom",
      http_method: "POST",
      status_code: "500",
    });

    const exception = entry.event.exception.values[0]!;
    expect(exception.type).toBe("Error");
    expect(exception.value).toContain("password=***");
    expect(exception.stacktrace?.frames.length).toBeGreaterThan(0);

    const serialized = JSON.stringify(entry.event);
    for (const secret of [
      "error-secret",
      "message-token",
      "header-secret",
      "cookie-secret",
      "csrf-secret",
      "body-secret",
      "query-secret",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    for (const forbiddenKey of ["authorization", "cookie", "requestBody"]) {
      expect(serialized).not.toContain(forbiddenKey);
    }
    // 请求对象、请求体、Cookie、面包屑等一律不进入事件
    expect(entry.event).not.toHaveProperty("request");
    expect(entry.event).not.toHaveProperty("breadcrumbs");
    expect(entry.event).not.toHaveProperty("extra");
  });

  it("4xx 与映射为 4xx 的 Prisma 错误不上报", async () => {
    await request(app.getHttpServer())
      .get("/error-reporting-test/bad-request")
      .set("X-Request-Id", "req-integration-400")
      .expect(400);

    await request(app.getHttpServer())
      .get("/error-reporting-test/mapped")
      .set("X-Request-Id", "req-integration-409")
      .expect(409);

    // 给异步 transport 留出时间；若误上报，上面的 wait 之外也能在数组中看到
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(
      received.some(
        (entry) => entry.event.tags?.["request_id"] === "req-integration-400",
      ),
    ).toBe(false);
    expect(
      received.some(
        (entry) => entry.event.tags?.["request_id"] === "req-integration-409",
      ),
    ).toBe(false);
  });
});

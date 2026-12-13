/**
 * @file Request-Id 中间件测试
 */
import { describe, expect, it, vi } from "vitest";
import { RequestIdMiddleware } from "../request-id.middleware";

describe("RequestIdMiddleware", () => {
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
});

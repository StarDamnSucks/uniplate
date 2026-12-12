/**
 * @file 认证 Cookie 工具单元测试
 *
 * 验证 Secure 标志在调用时读取 NODE_ENV，而不是在模块初始化时锁定。
 * esbuild 会提升 import，早于 main.ts 中的 dotenv.config() 执行，
 * 若在模块顶层缓存 NODE_ENV，仅写在 .env 中的生产配置会丢失 Secure。
 */

import type { Request, Response } from "express";
import { setAuthCookies } from "../set-auth-cookies";

describe("set-auth-cookies", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalTrustProxy = process.env.TRUST_PROXY;
  let cookie: ReturnType<typeof vi.fn>;
  let res: Response;

  beforeEach(() => {
    cookie = vi.fn();
    res = { cookie } as unknown as Response;
  });

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    if (originalTrustProxy === undefined) {
      delete process.env.TRUST_PROXY;
    } else {
      process.env.TRUST_PROXY = originalTrustProxy;
    }
  });

  it("生产环境为两个 Cookie 设置 secure: true", () => {
    process.env.NODE_ENV = "production";

    setAuthCookies(res, "rt", "csrf");

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: true }),
    );
    expect(cookie).toHaveBeenCalledWith(
      "csrf_token",
      "csrf",
      expect.objectContaining({ secure: true }),
    );
  });

  it("开发环境为两个 Cookie 设置 secure: false", () => {
    process.env.NODE_ENV = "development";

    setAuthCookies(res, "rt", "csrf");

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: false }),
    );
    expect(cookie).toHaveBeenCalledWith(
      "csrf_token",
      "csrf",
      expect.objectContaining({ secure: false }),
    );
  });

  it("配置受信代理且 XFP=https 时应设置 secure", () => {
    process.env.NODE_ENV = "development";
    process.env.TRUST_PROXY = "1";
    const req = {
      secure: false,
      headers: { "x-forwarded-proto": "https" },
    } as unknown as Request;

    setAuthCookies(res, "rt", "csrf", req);

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: true }),
    );
  });

  it("未配置受信代理时忽略可伪造的 X-Forwarded-Proto", () => {
    process.env.NODE_ENV = "development";
    delete process.env.TRUST_PROXY;
    const req = {
      secure: false,
      headers: { "x-forwarded-proto": "https" },
    } as unknown as Request;

    setAuthCookies(res, "rt", "csrf", req);

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: false }),
    );
  });

  it("生产环境纯 HTTP 请求不应设置无效的 Secure Cookie", () => {
    process.env.NODE_ENV = "production";
    const req = {
      secure: false,
      headers: {},
    } as unknown as Request;

    setAuthCookies(res, "rt", "csrf", req);

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: false }),
    );
  });
});

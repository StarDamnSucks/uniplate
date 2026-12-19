/**
 * @file 认证 Cookie 工具单元测试
 *
 * 重点验证：
 * - Secure 标志在调用时读取环境变量，而不是在模块初始化时锁定（esbuild 会把
 *   import 提升到 main.ts 的 dotenv.config() 之前）；
 * - 生产环境一律 Secure 并使用 __Host- 前缀，不信任客户端可伪造的
 *   X-Forwarded-Proto；
 * - 登出时同时清理带前缀与无前缀、Secure 与非 Secure 的历史 Cookie。
 */

import {
  clearAuthCookies,
  getAuthCookieConfig,
  isSecureRequest,
  setAuthCookies,
} from "../set-auth-cookies";
import type {
  HttpCookieOptions,
  HttpRequestLike,
  HttpResponseLike,
} from "../http-context";
import type { Mock } from "vitest";

describe("set-auth-cookies", () => {
  const originalEnv = {
    NODE_ENV: process.env["NODE_ENV"],
    TRUST_PROXY: process.env["TRUST_PROXY"],
    COOKIE_SECURE: process.env["COOKIE_SECURE"],
  };
  let cookie: Mock<
    (name: string, value: string, options: HttpCookieOptions) => void
  >;
  let clearCookie: Mock<
    (name: string, options?: HttpCookieOptions) => void
  >;
  let res: HttpResponseLike;

  function restoreEnv(key: keyof typeof originalEnv) {
    const value = originalEnv[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  beforeEach(() => {
    cookie = vi.fn();
    clearCookie = vi.fn();
    res = { cookie, clearCookie };
    delete process.env["COOKIE_SECURE"];
  });

  afterEach(() => {
    restoreEnv("NODE_ENV");
    restoreEnv("TRUST_PROXY");
    restoreEnv("COOKIE_SECURE");
  });

  it("生产环境使用 __Host- 前缀并设置 secure: true", () => {
    process.env["NODE_ENV"] = "production";

    setAuthCookies(res, "rt", "csrf");

    expect(cookie).toHaveBeenCalledWith(
      "__Host-refresh_token",
      "rt",
      expect.objectContaining({
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
      }),
    );
    expect(cookie).toHaveBeenCalledWith(
      "__Host-csrf_token",
      "csrf",
      expect.objectContaining({
        httpOnly: false,
        secure: true,
        sameSite: "lax",
        path: "/",
      }),
    );
  });

  it("生产环境伪造 X-Forwarded-Proto 不影响 Secure", () => {
    process.env["NODE_ENV"] = "production";
    process.env["TRUST_PROXY"] = "1";
    const req: HttpRequestLike = {
      secure: false,
      headers: { "x-forwarded-proto": "https" },
    };

    setAuthCookies(res, "rt", "csrf", req);

    expect(cookie).toHaveBeenCalledWith(
      "__Host-refresh_token",
      "rt",
      expect.objectContaining({ secure: true }),
    );
    expect(cookie).toHaveBeenCalledWith(
      "__Host-csrf_token",
      "csrf",
      expect.objectContaining({ secure: true }),
    );
  });

  it("开发环境使用无前缀 Cookie 且 secure: false", () => {
    process.env["NODE_ENV"] = "development";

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

  it("开发环境不直接信任 X-Forwarded-Proto（以 req.secure 为准）", () => {
    process.env["NODE_ENV"] = "development";
    process.env["TRUST_PROXY"] = "1";
    const req: HttpRequestLike = {
      secure: false,
      headers: { "x-forwarded-proto": "https" },
    };

    setAuthCookies(res, "rt", "csrf", req);

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: false }),
    );
  });

  it("Express 判定 req.secure 为 true 时使用 __Host- 前缀", () => {
    process.env["NODE_ENV"] = "development";
    const req: HttpRequestLike = { secure: true, headers: {} };

    setAuthCookies(res, "rt", "csrf", req);

    expect(cookie).toHaveBeenCalledWith(
      "__Host-refresh_token",
      "rt",
      expect.objectContaining({ secure: true }),
    );
  });

  it("COOKIE_SECURE=false 可显式关闭生产环境的 Secure（应急开关）", () => {
    process.env["NODE_ENV"] = "production";
    process.env["COOKIE_SECURE"] = "false";

    setAuthCookies(res, "rt", "csrf");

    expect(cookie).toHaveBeenCalledWith(
      "refresh_token",
      "rt",
      expect.objectContaining({ secure: false }),
    );
  });

  it("COOKIE_SECURE=true 在开发环境也可启用 __Host- 前缀", () => {
    process.env["NODE_ENV"] = "development";
    process.env["COOKIE_SECURE"] = "true";

    setAuthCookies(res, "rt", "csrf");

    expect(cookie).toHaveBeenCalledWith(
      "__Host-refresh_token",
      "rt",
      expect.objectContaining({ secure: true }),
    );
  });

  it("isSecureRequest 无请求对象时只在生产环境返回 true", () => {
    process.env["NODE_ENV"] = "production";
    expect(isSecureRequest()).toBe(true);
    process.env["NODE_ENV"] = "development";
    expect(isSecureRequest()).toBe(false);
  });

  it("getAuthCookieConfig 的名称与 Secure 成对出现", () => {
    process.env["NODE_ENV"] = "production";
    expect(getAuthCookieConfig()).toEqual({
      refreshToken: "__Host-refresh_token",
      csrfToken: "__Host-csrf_token",
      secure: true,
    });
    process.env["NODE_ENV"] = "development";
    expect(getAuthCookieConfig()).toEqual({
      refreshToken: "refresh_token",
      csrfToken: "csrf_token",
      secure: false,
    });
  });

  it("登出时清理带前缀与无前缀、Secure 与非 Secure 的全部历史 Cookie", () => {
    clearAuthCookies(res);

    for (const base of ["refresh_token", "csrf_token"]) {
      expect(clearCookie).toHaveBeenCalledWith(base, {
        path: "/",
        secure: false,
      });
      expect(clearCookie).toHaveBeenCalledWith(base, {
        path: "/",
        secure: true,
      });
      expect(clearCookie).toHaveBeenCalledWith(`__Host-${base}`, {
        path: "/",
        secure: true,
      });
    }
    // __Host- 前缀在非 Secure 响应中必然被浏览器拒绝，不应下发
    expect(clearCookie).not.toHaveBeenCalledWith("__Host-refresh_token", {
      path: "/",
      secure: false,
    });
  });
});

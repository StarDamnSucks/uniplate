/**
 * @file 认证 HTTP 工具服务单元测试
 *
 * Cookie 名随 Secure 变化：生产 HTTPS 为 __Host- 前缀，开发 HTTP 无前缀。
 * 读写两侧必须一致，否则会出现「登录写进去、刷新读不出来」。
 */

import type { Request } from "express";
import { AuthHttpService } from "../auth-http.service";

describe("AuthHttpService", () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const service = new AuthHttpService();

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
  });

  it("生产环境从 __Host- Cookie 读取 refresh/csrf", () => {
    process.env.NODE_ENV = "production";
    const req = {
      cookies: {
        "__Host-refresh_token": "host-rt",
        "__Host-csrf_token": "host-csrf",
        refresh_token: "legacy-rt",
        csrf_token: "legacy-csrf",
      },
      headers: { "x-csrf-token": "host-csrf" },
    } as unknown as Request;

    expect(service.extractRefreshParams(req)).toEqual({
      refreshToken: "host-rt",
      csrfToken: "host-csrf",
      csrfHeader: "host-csrf",
      ip: "0.0.0.0",
      userAgent: "",
    });
  });

  it("开发环境读取无前缀 Cookie", () => {
    process.env.NODE_ENV = "development";
    const req = {
      cookies: { refresh_token: "rt", csrf_token: "csrf" },
      headers: { "x-csrf-token": "csrf" },
    } as unknown as Request;

    expect(service.extractRefreshParams(req)).toEqual({
      refreshToken: "rt",
      csrfToken: "csrf",
      csrfHeader: "csrf",
      ip: "0.0.0.0",
      userAgent: "",
    });
  });

  it("刷新参数应携带客户端 IP 与 User-Agent 供复用告警审计", () => {
    process.env.NODE_ENV = "development";
    const req = {
      ip: "10.1.2.3",
      cookies: { refresh_token: "rt", csrf_token: "csrf" },
      headers: {
        "x-csrf-token": "csrf",
        "user-agent": "vitest-agent",
      },
    } as unknown as Request;

    expect(service.extractRefreshParams(req)).toMatchObject({
      ip: "10.1.2.3",
      userAgent: "vitest-agent",
    });
  });

  it("登出参数按同一套 Cookie 名读取 refresh token", () => {
    process.env.NODE_ENV = "production";
    const req = {
      cookies: { "__Host-refresh_token": "host-rt" },
      headers: { authorization: "Bearer access-token" },
    } as unknown as Request;

    expect(service.extractLogoutParams(req)).toEqual({
      accessToken: "access-token",
      refreshToken: "host-rt",
    });
  });

  it("缺少 Cookie 时返回空字符串/undefined", () => {
    process.env.NODE_ENV = "development";
    const req = { cookies: {}, headers: {} } as unknown as Request;

    expect(service.extractRefreshParams(req)).toEqual({
      refreshToken: "",
      csrfToken: "",
      csrfHeader: "",
      ip: "0.0.0.0",
      userAgent: "",
    });
    expect(service.extractLogoutParams(req)).toEqual({
      accessToken: undefined,
      refreshToken: undefined,
    });
  });
});

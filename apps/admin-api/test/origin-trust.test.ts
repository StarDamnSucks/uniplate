/**
 * @file 登录/刷新来源校验测试
 *
 * 回归：此前只比较 `Origin.host === Host`，任意 Host 的页面都能绕过
 * `CORS_ORIGIN` 白名单。现在同源必须同时命中已配置来源，
 * 非生产环境额外允许回环地址（Swagger Try it out）。
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_CORS_ORIGIN,
  isTrustedRequestOrigin,
  normalizeOriginHost,
} from "@/config/cors";

describe("isTrustedRequestOrigin", () => {
  it("无 Origin（非浏览器客户端）应放行", () => {
    expect(isTrustedRequestOrigin(undefined, "api.example", undefined)).toBe(
      true,
    );
  });

  it("Origin 精确命中白名单应放行", () => {
    expect(
      isTrustedRequestOrigin(
        "https://admin.example",
        "api.example",
        "https://admin.example",
      ),
    ).toBe(true);
  });

  it("配置为 * 时应放行任意来源", () => {
    expect(
      isTrustedRequestOrigin("https://evil.example", "api.example", "*"),
    ).toBe(true);
  });

  it("同源且 Host 属于白名单时应放行", () => {
    expect(
      isTrustedRequestOrigin(
        "https://admin.example",
        "admin.example",
        "https://admin.example",
      ),
    ).toBe(true);
  });

  it("同源但 scheme 不一致时不应放行（HTTP 页面不能借用 HTTPS 白名单）", () => {
    expect(
      isTrustedRequestOrigin(
        "http://admin.example",
        "admin.example",
        "https://admin.example",
      ),
    ).toBe(false);
    // 端口同样属于 origin，不能因为 host 相同就放行
    expect(
      isTrustedRequestOrigin(
        "https://admin.example:8443",
        "admin.example:8443",
        "https://admin.example",
      ),
    ).toBe(false);
  });

  it("仅 Host 相同但不在白名单时不应放行（防 DNS rebinding）", () => {
    expect(
      isTrustedRequestOrigin(
        "https://evil.example",
        "evil.example",
        "https://admin.example",
      ),
    ).toBe(false);
  });

  it("同源回环地址应放行（Swagger / 本地 docker run）", () => {
    expect(
      isTrustedRequestOrigin(
        "http://localhost:8080",
        "localhost:8080",
        "https://admin.example",
      ),
    ).toBe(true);
    expect(
      isTrustedRequestOrigin(
        "http://127.0.0.1:8080",
        "127.0.0.1:8080",
        "https://admin.example",
      ),
    ).toBe(true);
  });

  it("未配置 CORS_ORIGIN 时回退到默认来源并据此判断", () => {
    const host = normalizeOriginHost(DEFAULT_CORS_ORIGIN);
    expect(
      isTrustedRequestOrigin(DEFAULT_CORS_ORIGIN, host ?? undefined, undefined),
    ).toBe(true);
    expect(
      isTrustedRequestOrigin("https://evil.example", "evil.example", undefined),
    ).toBe(false);
  });
});

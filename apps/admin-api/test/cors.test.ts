/**
 * @file CORS 来源解析与 Origin host 归一化测试
 *
 * `main.ts` 的 CORS 配置与 `AuthController` 的登录 CSRF 来源校验必须共用
 * 同一份来源列表，否则未显式配置 `CORS_ORIGIN` 时校验会静默关闭。
 */
import { describe, expect, it } from "vitest";

import {
  CORS_ALLOWED_HEADERS,
  CORS_EXPOSED_HEADERS,
  DEFAULT_CORS_ORIGIN,
  normalizeOrigin,
  normalizeOriginHost,
  resolveCorsOrigins,
} from "@/config/cors";

describe("CORS 头配置", () => {
  it("应允许并暴露 X-Request-Id，便于跨域前端透传与读取排障 ID", () => {
    expect(CORS_ALLOWED_HEADERS).toContain("X-Request-Id");
    expect(CORS_EXPOSED_HEADERS).toContain("X-Request-Id");
  });

  it("应允许跨域创建请求携带 Idempotency-Key", () => {
    expect(CORS_ALLOWED_HEADERS).toContain("Idempotency-Key");
  });
});

describe("resolveCorsOrigins", () => {
  it("未配置时回退到默认来源而不是空数组", () => {
    expect(resolveCorsOrigins(undefined)).toEqual([DEFAULT_CORS_ORIGIN]);
    expect(resolveCorsOrigins("")).toEqual([DEFAULT_CORS_ORIGIN]);
    expect(resolveCorsOrigins("   ")).toEqual([DEFAULT_CORS_ORIGIN]);
  });

  it("支持逗号分隔并去除空白", () => {
    expect(
      resolveCorsOrigins(" http://localhost:8081 , https://admin.example "),
    ).toEqual(["http://localhost:8081", "https://admin.example"]);
  });

  it("忽略空条目", () => {
    expect(resolveCorsOrigins("http://a.example,,http://b.example,")).toEqual([
      "http://a.example",
      "http://b.example",
    ]);
  });

  it("保留通配符", () => {
    expect(resolveCorsOrigins("*")).toEqual(["*"]);
  });
});

describe("normalizeOriginHost", () => {
  it("取出 host（含端口）", () => {
    expect(normalizeOriginHost("https://admin.example:8443")).toBe(
      "admin.example:8443",
    );
    expect(normalizeOriginHost("http://localhost:8081")).toBe(
      "localhost:8081",
    );
  });

  it("对 null 字面量、空值与非法 URL 返回 null", () => {
    // 沙箱 iframe / file:// 页面会发送 Origin: null，不能当作同源
    expect(normalizeOriginHost("null")).toBeNull();
    expect(normalizeOriginHost("")).toBeNull();
    expect(normalizeOriginHost(undefined)).toBeNull();
    expect(normalizeOriginHost("not-a-url")).toBeNull();
  });
});

describe("normalizeOrigin", () => {
  it("保留 scheme 并归一化默认端口", () => {
    expect(normalizeOrigin("https://admin.example:443")).toBe(
      "https://admin.example",
    );
    expect(normalizeOrigin("http://admin.example")).toBe(
      "http://admin.example",
    );
    // 同一 host 的不同 scheme 必须得到不同结果
    expect(normalizeOrigin("http://admin.example")).not.toBe(
      normalizeOrigin("https://admin.example"),
    );
  });

  it("对 null 字面量、空值与非法 URL 返回 null", () => {
    expect(normalizeOrigin("null")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
    expect(normalizeOrigin("not-a-url")).toBeNull();
  });
});

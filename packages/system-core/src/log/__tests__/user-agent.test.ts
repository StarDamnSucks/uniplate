/**
 * @file User-Agent 解析单元测试
 */

import { describe, expect, it } from "vitest";
import { parseUserAgent } from "../user-agent";

describe("parseUserAgent", () => {
  it("应解析 Chrome / macOS", () => {
    const result = parseUserAgent(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    );
    expect(result.browser).toContain("Chrome");
    expect(result.os.toLowerCase()).toContain("mac");
  });

  it("应解析 Windows 浏览器", () => {
    const result = parseUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 Edg/124.0.0.0",
    );
    expect(result.browser).toContain("Edge");
    expect(result.os).toContain("Windows");
  });

  it("空 User-Agent 应返回空字符串", () => {
    expect(parseUserAgent()).toEqual({ browser: "", os: "" });
    expect(parseUserAgent("")).toEqual({ browser: "", os: "" });
  });

  it("结果长度不应超过数据库列限制", () => {
    const result = parseUserAgent(`Mozilla/5.0 ${"x".repeat(1000)}`);
    expect(result.browser.length).toBeLessThanOrEqual(200);
    expect(result.os.length).toBeLessThanOrEqual(200);
  });
});

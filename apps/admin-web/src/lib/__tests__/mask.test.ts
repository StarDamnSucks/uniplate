/**
 * @file 敏感信息掩码工具测试
 *
 * 覆盖手机号、邮箱、IP、通用掩码与空值占位。
 */
import { describe, expect, it } from "vitest";

import { maskEmail, maskIp, maskPhone, maskValue } from "../mask";

describe("maskPhone", () => {
  it("保留前 3 位与后 4 位", () => {
    expect(maskPhone("13800138000")).toBe("138****8000");
  });

  it("过短时整体打码", () => {
    expect(maskPhone("1234567")).toBe("****");
  });
});

describe("maskEmail", () => {
  it("保留用户名首字符与完整域名", () => {
    expect(maskEmail("alice@example.com")).toBe("a***@example.com");
  });

  it("缺少本地部分或域名时走通用掩码", () => {
    expect(maskEmail("@example.com")).toBe("@****m");
    expect(maskEmail("alice@")).toBe("a****@");
    expect(maskEmail("not-an-email")).toBe("n****l");
  });
});

describe("maskIp", () => {
  it("IPv4 保留前两段", () => {
    expect(maskIp("192.168.1.10")).toBe("192.168.*.*");
  });

  it("IPv6 保留前两组", () => {
    expect(maskIp("2001:db8::1")).toBe("2001:db8:*");
  });

  it("非 IP 文本走通用掩码", () => {
    expect(maskIp("localhost")).toBe("l****t");
  });
});

describe("maskValue", () => {
  it("空值统一展示占位符", () => {
    expect(maskValue(null)).toBe("-");
    expect(maskValue(undefined)).toBe("-");
    expect(maskValue("   ")).toBe("-");
  });

  it("按类型分发", () => {
    expect(maskValue("13800138000", "phone")).toBe("138****8000");
    expect(maskValue("alice@example.com", "email")).toBe("a***@example.com");
    expect(maskValue("192.168.1.10", "ip")).toBe("192.168.*.*");
    expect(maskValue("secret")).toBe("s****t");
  });
});

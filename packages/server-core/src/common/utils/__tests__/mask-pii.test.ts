/**
 * @file PII 掩码工具测试
 *
 * 覆盖：
 * - 手机号/邮箱/IP/通用掩码的固定格式
 * - 空值保持可空语义
 * - 对已掩码文本幂等（前端兜底掩码不会二次变形）
 * - 非法或过短输入整体打码
 */

import { describe, expect, it } from "vitest";
import {
  maskEmail,
  maskIp,
  maskPhone,
  maskPii,
} from "../mask-pii";

describe("maskPii", () => {
  it("按类型掩码", () => {
    expect(maskPii("13800138000", "phone")).toBe("138****8000");
    expect(maskPii("alice@example.com", "email")).toBe("a***@example.com");
    expect(maskPii("192.168.1.10", "ip")).toBe("192.168.*.*");
    expect(maskPii("secret")).toBe("s****t");
  });

  it("保留空值语义", () => {
    expect(maskPii(null)).toBeNull();
    expect(maskPii(undefined)).toBeUndefined();
    expect(maskPii("")).toBe("");
    expect(maskPii("   ")).toBe("   ");
  });

  it("对已掩码文本幂等", () => {
    expect(maskPii("138****8000", "phone")).toBe("138****8000");
    expect(maskPii("a***@example.com", "email")).toBe("a***@example.com");
    expect(maskPii("192.168.*.*", "ip")).toBe("192.168.*.*");
    expect(maskPii("s****t")).toBe("s****t");
  });
});

describe("maskPhone", () => {
  it("保留前 3 位与后 4 位", () => {
    expect(maskPhone("13800138000")).toBe("138****8000");
  });

  it("过短号码整体打码", () => {
    expect(maskPhone("1234567")).toBe("****");
  });
});

describe("maskEmail", () => {
  it("保留用户名首字符与域名", () => {
    expect(maskEmail("alice@example.com")).toBe("a***@example.com");
  });

  it("缺少 @ 或本地部分为空时走通用掩码", () => {
    expect(maskEmail("no-at-sign")).toBe("n****n");
    expect(maskEmail("@example.com")).toBe("@****m");
  });
});

describe("maskIp", () => {
  it("IPv4 保留前两段", () => {
    expect(maskIp("10.20.30.40")).toBe("10.20.*.*");
  });

  it("IPv6 保留前两组", () => {
    expect(maskIp("2001:db8::1")).toBe("2001:db8:*");
  });

  it("无法识别的形式走通用掩码", () => {
    expect(maskIp("localhost")).toBe("l****t");
  });
});

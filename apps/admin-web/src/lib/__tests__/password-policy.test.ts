/**
 * @file 前端密码策略单元测试
 */

import { describe, expect, it } from "vitest";

import { validatePassword } from "../password-policy";

describe("validatePassword", () => {
  it("应拒绝扩充后的常见弱口令变体", () => {
    for (const value of ["admin@123", "qwerty123!", "Rush2112", "Test1234"]) {
      expect(validatePassword(value)).toBe("密码过于简单，请更换");
    }
  });

  it("应大小写与首尾空白不敏感地拒绝弱口令", () => {
    expect(validatePassword(" Admin@123 ")).toBe("密码过于简单，请更换");
    expect(validatePassword("QWERTY123!")).toBe("密码过于简单，请更换");
  });

  it("强密码应通过校验", () => {
    expect(validatePassword("Str0ngPass123")).toBeNull();
    expect(validatePassword("Uniplate@2026")).toBeNull();
  });
});

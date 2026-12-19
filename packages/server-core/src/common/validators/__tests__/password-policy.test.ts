/**
 * @file 密码策略单元测试
 */

import { describe, expect, it } from "vitest";
import { isCommonPassword } from "../password-policy";

describe("isCommonPassword", () => {
  it("应识别常见弱口令且大小写不敏感", () => {
    expect(isCommonPassword("password123")).toBe(true);
    expect(isCommonPassword("Password123")).toBe(true);
    expect(isCommonPassword(" admin123 ")).toBe(true);
  });

  it("应识别扩充后的弱口令及大小写/空白变体", () => {
    for (const value of [
      "admin@123",
      "qwerty123!",
      "rush2112",
      "test1234",
      "hello123",
    ]) {
      expect(isCommonPassword(value)).toBe(true);
    }
    expect(isCommonPassword(" Admin@123 ")).toBe(true);
    expect(isCommonPassword("QWERTY123!")).toBe(true);
  });

  it("强密码不应命中", () => {
    expect(isCommonPassword("Str0ngPass123")).toBe(false);
    expect(isCommonPassword("Un1plate@2026")).toBe(false);
  });
});

import { describe, expect, it } from "vitest";

import {
  hasAnyPermission,
  hasPermission,
  isAllowed,
  isSuperAdmin,
} from "../permissions";

describe("permissions 工具", () => {
  it("超级管理员拥有全部权限", () => {
    expect(isSuperAdmin(["*:*:*"])).toBe(true);
    expect(hasPermission(["*:*:*"], "system:user:add")).toBe(true);
    expect(hasAnyPermission(["*:*:*"], ["a", "b"])).toBe(true);
  });

  it("精确匹配权限码", () => {
    expect(hasPermission(["system:user:add"], "system:user:add")).toBe(true);
    expect(hasPermission(["system:user:add"], "system:user:edit")).toBe(false);
  });

  it("空权限码视为放行", () => {
    expect(hasPermission([], undefined)).toBe(true);
  });

  it("anyOf 命中任意一个即可", () => {
    expect(hasAnyPermission(["b"], ["a", "b"])).toBe(true);
    expect(hasAnyPermission(["c"], ["a", "b"])).toBe(false);
    expect(hasAnyPermission([], undefined)).toBe(false);
  });

  it("isAllowed 同时处理 permission 与 anyOf", () => {
    expect(isAllowed([], {})).toBe(true);
    expect(isAllowed([], { permission: "a" })).toBe(false);
    expect(isAllowed(["a"], { permission: "a" })).toBe(true);
    expect(isAllowed(["b"], { anyOf: ["a", "b"] })).toBe(true);
    expect(isAllowed([], { anyOf: ["a", "b"] })).toBe(false);
  });
});

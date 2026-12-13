/**
 * @file 强制修改密码守卫测试
 */

import { describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import { MustChangePasswordGuard } from "../must-change-password.guard";

function createContext(path: string, mustChangePassword?: boolean) {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        path,
        user: mustChangePassword === undefined ? undefined : { mustChangePassword },
      }),
    }),
  } as any;
}

describe("MustChangePasswordGuard", () => {
  const guard = new MustChangePasswordGuard();

  it("未标记强制改密时应放行", () => {
    expect(guard.canActivate(createContext("/sys-users", false))).toBe(true);
    expect(guard.canActivate(createContext("/sys-users"))).toBe(true);
  });

  it("强制改密期间仅允许白名单路径", () => {
    expect(
      guard.canActivate(createContext("/auth/change-password", true)),
    ).toBe(true);
    expect(guard.canActivate(createContext("/auth/me", true))).toBe(true);
    expect(guard.canActivate(createContext("/auth/logout", true))).toBe(true);
  });

  it("强制改密期间访问其他接口应拒绝", () => {
    expect(() =>
      guard.canActivate(createContext("/sys-users", true)),
    ).toThrow(ForbiddenException);
  });

  it("白名单路径带尾斜杠时应按同一路径处理", () => {
    expect(guard.canActivate(createContext("/auth/me/", true))).toBe(true);
    expect(
      guard.canActivate(createContext("/auth/change-password/", true)),
    ).toBe(true);
    expect(guard.canActivate(createContext("/auth/logout///", true))).toBe(true);
  });

  it("白名单路径大小写不敏感（Express 默认路由不区分大小写）", () => {
    expect(guard.canActivate(createContext("/Auth/Me", true))).toBe(true);
    expect(guard.canActivate(createContext("/AUTH/LOGOUT/", true))).toBe(true);
    expect(() =>
      guard.canActivate(createContext("/Sys-Users", true)),
    ).toThrow(ForbiddenException);
  });
});

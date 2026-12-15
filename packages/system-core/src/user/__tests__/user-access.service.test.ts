/**
 * @file 用户访问控制服务单元测试
 *
 * 覆盖用户域三类校验：超管保护、数据权限范围、角色层级。
 * 这些校验同时服务用户管理与认证入口（如解除登录锁定），
 * 任一口径回退都会导致越权写操作。
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { ForbiddenException, NotFoundException } from "@nestjs/common";
import { UserAccessService } from "../user-access.service";
import { resolveAndApplyDataScope } from "../../rbac/data-scope-resolver";

vi.mock("../../rbac/data-scope-resolver", () => ({
  resolveAndApplyDataScope: vi.fn(),
}));

describe("UserAccessService", () => {
  const mockPrisma = {
    sysUser: { findFirst: vi.fn() },
    sysUserRole: { findMany: vi.fn() },
  };
  const mockCacheHelper = {};

  const operator: any = {
    id: "1",
    username: "operator",
    nickname: "操作员",
    userType: 1,
    isAdmin: false,
    deptId: "10",
    roleIds: ["1"],
    status: 1,
  };

  const targetUser = {
    userId: BigInt(2),
    username: "target",
    isAdmin: false,
    status: 1,
    deptId: BigInt(10),
  };

  let service: UserAccessService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new UserAccessService(
      mockPrisma as any,
      mockCacheHelper as any,
    );
    vi.mocked(resolveAndApplyDataScope).mockResolvedValue(undefined);
    mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
  });

  it("用户名不存在时应返回 404", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValueOnce(null);

    const error = await service
      .findManageableUserByUsernameOrThrow("ghost", operator)
      .catch((err: unknown) => err);

    expect(error).toBeInstanceOf(NotFoundException);
    expect((error as Error).message).toBe("用户不存在或无权操作");
    expect(resolveAndApplyDataScope).not.toHaveBeenCalled();
  });

  it("非超管解锁超管账号时应返回 403，且先于数据范围判断", async () => {
    mockPrisma.sysUser.findFirst.mockResolvedValueOnce({
      ...targetUser,
      username: "admin",
      isAdmin: true,
    });

    await expect(
      service.findManageableUserByUsernameOrThrow("admin", operator),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(resolveAndApplyDataScope).not.toHaveBeenCalled();
  });

  it("目标不在数据权限范围内时应返回 404", async () => {
    mockPrisma.sysUser.findFirst
      .mockResolvedValueOnce(targetUser)
      .mockResolvedValueOnce(null);

    await expect(
      service.findManageableUserByUsernameOrThrow("target", operator),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(resolveAndApplyDataScope).toHaveBeenCalledTimes(1);
  });

  it("目标角色层级高于操作者时应返回 403", async () => {
    mockPrisma.sysUser.findFirst
      .mockResolvedValueOnce(targetUser)
      .mockResolvedValueOnce({ userId: targetUser.userId });
    mockPrisma.sysUserRole.findMany
      .mockResolvedValueOnce([{ roleId: BigInt(1) }])
      .mockResolvedValueOnce([{ roleId: BigInt(2) }]);

    await expect(
      service.findManageableUserByUsernameOrThrow("target", operator),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("超管操作普通用户时跳过数据范围与角色层级查询", async () => {
    const admin: any = { ...operator, isAdmin: true };
    mockPrisma.sysUser.findFirst.mockResolvedValueOnce(targetUser);

    const result = await service.findManageableUserByUsernameOrThrow(
      "target",
      admin,
    );

    expect(result).toEqual(targetUser);
    expect(resolveAndApplyDataScope).not.toHaveBeenCalled();
    expect(mockPrisma.sysUserRole.findMany).not.toHaveBeenCalled();
  });

  it("同角色层级的普通目标应通过校验", async () => {
    mockPrisma.sysUser.findFirst
      .mockResolvedValueOnce(targetUser)
      .mockResolvedValueOnce({ userId: targetUser.userId });
    mockPrisma.sysUserRole.findMany
      .mockResolvedValueOnce([{ roleId: BigInt(1) }])
      .mockResolvedValueOnce([{ roleId: BigInt(1) }]);

    await expect(
      service.findManageableUserByUsernameOrThrow("target", operator),
    ).resolves.toEqual(targetUser);
  });
});

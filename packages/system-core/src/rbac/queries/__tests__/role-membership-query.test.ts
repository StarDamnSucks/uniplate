/**
 * @file 用户-角色关联查询单元测试
 *
 * 锁定三种读取口径（all / active / notDeleted）的 where 形态，
 * 以及层级判定的唯一实现。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROLE_MEMBERSHIP_SCOPES,
  findRoleMemberIds,
  findUserRoleIdSet,
  findUserRoleIds,
  findUserRoleLinks,
  hasHigherRole,
  toRoleIdSet,
  userHasRole,
} from "../role-membership-query";
import {
  ACTIVE_ROLE_FILTER,
  NOT_DELETED_ROLE_FILTER,
} from "../../relation-filters";

describe("role-membership-query", () => {
  const mockFindMany = vi.fn();
  const client = { sysUserRole: { findMany: mockFindMany } } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    mockFindMany.mockResolvedValue([]);
  });

  it("口径常量直接复用 relation-filters，避免第二份定义", () => {
    expect(ROLE_MEMBERSHIP_SCOPES.active).toBe(ACTIVE_ROLE_FILTER);
    expect(ROLE_MEMBERSHIP_SCOPES.notDeleted).toBe(NOT_DELETED_ROLE_FILTER);
    expect(ROLE_MEMBERSHIP_SCOPES.all).toEqual({});
  });

  it("all 口径不附加角色过滤（层级比较不读角色状态）", async () => {
    await findUserRoleIds(client, BigInt(2));

    expect(mockFindMany).toHaveBeenCalledWith({
      where: { userId: BigInt(2) },
      select: { roleId: true },
    });
  });

  it("active 口径过滤停用与软删角色", async () => {
    await findUserRoleIds(client, BigInt(2), "active");

    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        userId: BigInt(2),
        role: { status: 1, deletedAt: null },
      },
      select: { roleId: true },
    });
  });

  it("notDeleted 口径只过滤软删（保留停用角色用于回显）", async () => {
    await findUserRoleIds(client, BigInt(2), "notDeleted");

    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        userId: BigInt(2),
        role: { deletedAt: null },
      },
      select: { roleId: true },
    });
  });

  it("角色 ID 集合统一转字符串，保留 BigInt 精度", async () => {
    mockFindMany.mockResolvedValue([
      { roleId: BigInt("9007199254740993") },
      { roleId: BigInt(2) },
    ]);

    const result = await findUserRoleIdSet(client, BigInt(1));

    expect(result).toEqual(new Set(["9007199254740993", "2"]));
  });

  it("查询角色成员时返回用户 ID", async () => {
    mockFindMany.mockResolvedValue([
      { userId: BigInt(7) },
      { userId: BigInt(8) },
    ]);

    const result = await findRoleMemberIds(client, BigInt(3));

    expect(result).toEqual([BigInt(7), BigInt(8)]);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { roleId: BigInt(3) },
      select: { userId: true },
    });
  });

  it("批量查询关联时一次拿全目标并支持口径", async () => {
    mockFindMany.mockResolvedValue([
      { userId: BigInt(7), roleId: BigInt(3) },
    ]);

    const result = await findUserRoleLinks(
      client,
      [BigInt(7), BigInt(8)],
      "active",
    );

    expect(result).toEqual([{ userId: BigInt(7), roleId: BigInt(3) }]);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: {
        userId: { in: [BigInt(7), BigInt(8)] },
        role: { status: 1, deletedAt: null },
      },
      select: { userId: true, roleId: true },
    });
  });

  it("空目标列表不查库", async () => {
    await expect(findUserRoleLinks(client, [])).resolves.toEqual([]);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("userHasRole 复用用户角色读取", async () => {
    mockFindMany.mockResolvedValue([{ roleId: BigInt(3) }]);

    await expect(
      userHasRole(client, BigInt(7), BigInt(3)),
    ).resolves.toBe(true);
    await expect(
      userHasRole(client, BigInt(7), BigInt(4)),
    ).resolves.toBe(false);
  });

  it("hasHigherRole 只在目标持有操作者没有的角色时返回 true", () => {
    expect(hasHigherRole(["1", "2"], ["2"])).toBe(false);
    expect(hasHigherRole(["1", "2"], ["2", "3"])).toBe(true);
    expect(hasHigherRole(new Set(["1"]), [])).toBe(false);
  });

  it("toRoleIdSet 兼容 bigint / string / number", () => {
    expect(toRoleIdSet([BigInt(1), "2", 3])).toEqual(
      new Set(["1", "2", "3"]),
    );
  });
});

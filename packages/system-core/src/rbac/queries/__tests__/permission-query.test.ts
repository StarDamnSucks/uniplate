/**
 * @file 用户权限查询单元测试
 *
 * 锁定唯一 SQL 的过滤口径：启用且未软删的角色/菜单、非空权限标识，
 * 以及用户 ID 必须走参数化。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  findUserPermissions,
  userHasPermission,
} from "../permission-query";

describe("permission-query", () => {
  const mockQueryRaw = vi.fn();
  const client = { $queryRaw: mockQueryRaw } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryRaw.mockResolvedValue([]);
  });

  /** 取最近一次原生查询的 SQL 文本 */
  function lastSql(): string {
    return (mockQueryRaw.mock.calls.at(-1)?.[0] as string[]).join(" ");
  }

  it("应返回去重后的权限集合", async () => {
    mockQueryRaw.mockResolvedValue([
      { permission: "system:user:list" },
      { permission: "system:role:grant" },
      { permission: "system:user:list" },
    ]);

    const result = await findUserPermissions(client, BigInt(2));

    expect(result).toEqual(
      new Set(["system:user:list", "system:role:grant"]),
    );
  });

  it("SQL 必须同时过滤停用/软删角色与菜单，并排除空权限", async () => {
    await findUserPermissions(client, BigInt(2));
    const sql = lastSql();

    expect(sql).toContain("r.status = 1");
    expect(sql).toContain("r.deleted_at IS NULL");
    expect(sql).toContain("m.status = 1");
    expect(sql).toContain("m.deleted_at IS NULL");
    expect(sql).toContain("m.permission IS NOT NULL");
    expect(sql).toContain("m.permission <> ''");
    // 历史漂移写法不允许回归
    expect(sql).not.toContain("!= ''");
  });

  it("用户 ID 必须参数化，不拼进 SQL 文本", async () => {
    const userId = BigInt("9007199254740993");
    await findUserPermissions(client, userId);

    expect(lastSql()).not.toContain("9007199254740993");
    expect(mockQueryRaw.mock.calls[0]?.[1]).toBe(userId);
  });

  it("userHasPermission 与权限集合共用同一实现", async () => {
    mockQueryRaw.mockResolvedValue([
      { permission: "system:role:grant" },
    ]);

    await expect(
      userHasPermission(client, BigInt(2), "system:role:grant"),
    ).resolves.toBe(true);
    await expect(
      userHasPermission(client, BigInt(2), "system:role:edit"),
    ).resolves.toBe(false);

    // 两次判断都走 findUserPermissions，不允许另写一份 SQL
    expect(mockQueryRaw).toHaveBeenCalledTimes(2);
    expect(mockQueryRaw.mock.calls[0]?.[0]).toEqual(
      mockQueryRaw.mock.calls[1]?.[0],
    );
  });
});

/**
 * @file 角色授权服务契约测试
 *
 * 授权读写与数据权限边界从 SysRoleService 拆出后，直接验证新服务
 * 独立承担授权策略、关联表写入与缓存失效，避免门面测试掩盖职责回退。
 */
import type { CurrentUser } from "@uniplate/server-core";
import { describe, expect, it, vi } from "vitest";

import { RoleAuthzService } from "../role-authz.service";
import { RoleGrantService } from "../role-grant.service";

/** 超管操作者 */
const adminUser: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "Admin",
  userType: "admin",
  isAdmin: true,
  roleIds: ["1"],
  deptId: "1",
  status: 1,
};

/** 普通操作者 */
const normalUser: CurrentUser = {
  ...adminUser,
  id: "2",
  username: "operator",
  isAdmin: false,
  roleIds: ["2"],
};

/** 创建授权服务所需的缓存替身 */
function createCache() {
  return {
    invalidateFor: vi.fn(),
    getOrSetVersioned: vi.fn(async (_key: string, _versionKey: string, factory: () => Promise<unknown>) => factory()),
  } as any;
}

/** 构造授权服务及其真实授权判定协作者 */
function createGrantService(permissions: string[] = []) {
  const prisma = {
    $queryRaw: vi.fn().mockResolvedValue(
      permissions.map((permission) => ({ permission })),
    ),
    $transaction: vi.fn(),
    sysRole: { findUnique: vi.fn() },
    sysRoleMenu: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    sysRoleDept: { findMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
  } as any;
  const cache = createCache();
  const authz = new RoleAuthzService(prisma, cache);
  const service = new RoleGrantService(prisma, cache, authz);
  return { service, prisma, cache };
}

describe("RoleGrantService", () => {
  it("创建全部/自定义数据权限角色时校验 role:grant", async () => {
    const { service, prisma } = createGrantService();

    await expect(
      service.assertCanCreateWithGrants(2, undefined, normalUser),
    ).rejects.toThrow("创建非仅本人数据权限角色需要 system:role:grant 权限");
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it.each([3, 4])(
    "创建 dataScope=%i 的角色同样校验 role:grant",
    async (dataScope) => {
      const denied = createGrantService();
      await expect(
        denied.service.assertCanCreateWithGrants(
          dataScope,
          undefined,
          normalUser,
        ),
      ).rejects.toThrow("创建非仅本人数据权限角色需要 system:role:grant 权限");

      const allowed = createGrantService(["system:role:grant"]);
      await expect(
        allowed.service.assertCanCreateWithGrants(
          dataScope,
          undefined,
          normalUser,
        ),
      ).resolves.toBeUndefined();
    },
  );

  it("创建仅本人数据权限角色不要求 role:grant", async () => {
    const { service, prisma } = createGrantService();

    await expect(
      service.assertCanCreateWithGrants(5, undefined, normalUser),
    ).resolves.toBeUndefined();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("创建非自定义范围时携带部门仍先校验授权", async () => {
    const { service } = createGrantService();

    await expect(
      service.assertCanCreateWithGrants(3, ["2"], normalUser),
    ).rejects.toThrow("创建非仅本人数据权限角色需要 system:role:grant 权限");
  });

  it("修改数据权限范围时校验 role:grant，拥有权限后放行", async () => {
    const denied = createGrantService();
    await expect(
      denied.service.assertCanChangeDataScope(5, 3, normalUser),
    ).rejects.toThrow("修改数据权限范围需要 system:role:grant 权限");

    const allowed = createGrantService(["system:role:grant"]);
    await expect(
      allowed.service.assertCanChangeDataScope(5, 3, normalUser),
    ).resolves.toBeUndefined();
  });

  it("独立完成菜单授权写入与角色缓存失效", async () => {
    const { service, prisma, cache } = createGrantService();
    prisma.sysRole.findUnique.mockResolvedValue({
      roleId: BigInt(1),
      isSystem: false,
      dataScope: 5,
    });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        { menu_id: BigInt(10), permission: "system:menu:list" },
      ]),
      sysRoleMenu: { deleteMany: vi.fn(), createMany: vi.fn() },
    };
    prisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

    await expect(
      service.assignMenus(BigInt(1), ["10", "10"], adminUser),
    ).resolves.toEqual({ success: true });

    expect(tx.sysRoleMenu.deleteMany).toHaveBeenCalledWith({
      where: { roleId: BigInt(1) },
    });
    expect(tx.sysRoleMenu.createMany).toHaveBeenCalledWith({
      data: [{ roleId: BigInt(1), menuId: BigInt(10) }],
    });
    expect(cache.invalidateFor).toHaveBeenCalledWith({
      entity: "role",
      id: BigInt(1),
      fields: ["menus"],
    });
  });

  it("assignMenus 事务内的权限与可见菜单查询应复用 tx，不再向连接池借连接", async () => {
    let inTransaction = false;
    const poolExhausted = () => {
      if (inTransaction) throw new Error("P2024: Connection pool timeout");
      return [];
    };
    const prisma = {
      $queryRaw: vi.fn(poolExhausted),
      $transaction: vi.fn(async (fn: any) => {
        inTransaction = true;
        try {
          return await fn(tx);
        } finally {
          inTransaction = false;
        }
      }),
      sysRole: {
        findUnique: vi.fn().mockResolvedValue({
          roleId: BigInt(3),
          isSystem: false,
          dataScope: 5,
        }),
      },
      sysUserRole: { findMany: vi.fn(poolExhausted) },
      sysRoleMenu: { findMany: vi.fn(poolExhausted) },
    } as any;
    const cache = createCache();
    const authz = new RoleAuthzService(prisma, cache);
    const service = new RoleGrantService(prisma, cache, authz);

    const tx = {
      $queryRaw: vi
        .fn()
        // lockRoleRow
        .mockResolvedValueOnce([{ role_id: BigInt(3) }])
        // 菜单行锁查询
        .mockResolvedValueOnce([
          {
            menu_id: BigInt(10),
            permission: "system:menu:list",
            creator_id: BigInt(99),
          },
        ])
        // getUserPermissions
        .mockResolvedValueOnce([{ permission: "system:menu:list" }]),
      sysUserRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
      },
      sysRoleMenu: {
        findMany: vi.fn().mockResolvedValue([{ menuId: BigInt(10) }]),
        deleteMany: vi.fn(),
        createMany: vi.fn(),
      },
    };

    // 非超管分配他人创建的菜单，需事务内复查权限与菜单可见性
    await expect(
      service.assignMenus(BigInt(3), ["10"], normalUser),
    ).resolves.toEqual({ success: true });
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(1);
    expect(tx.sysRoleMenu.findMany).toHaveBeenCalledTimes(1);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it("清理部门关联与角色全部授权均收口在授权服务", async () => {
    const { service } = createGrantService();
    const tx = {
      sysRoleDept: { deleteMany: vi.fn() },
      sysRoleMenu: { deleteMany: vi.fn() },
    } as any;

    await service.clearRoleDepts(tx, BigInt(1));
    expect(tx.sysRoleDept.deleteMany).toHaveBeenCalledWith({
      where: { roleId: BigInt(1) },
    });

    await service.clearRoleGrants(tx, BigInt(1));
    expect(tx.sysRoleMenu.deleteMany).toHaveBeenCalledWith({
      where: { roleId: BigInt(1) },
    });
    expect(tx.sysRoleDept.deleteMany).toHaveBeenCalledTimes(2);
  });
});

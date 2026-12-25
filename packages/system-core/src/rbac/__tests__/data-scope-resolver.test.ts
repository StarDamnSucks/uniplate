/**
 * @file 数据权限解析器测试
 *
 * 重点验证 fail-closed 行为：无启用角色/无有效数据权限时拒绝访问。
 */

import type { Prisma } from "@prisma/client";
import {
  areDeptsInDataScope,
  areDeptsInDataScopeInTx,
  isDeptInDataScope,
  resolveAndApplyDataScope,
  resolveVisibleDeptIds,
} from "../data-scope-resolver";
import type { CurrentUser } from "@uniplate/server-core";

const USER: CurrentUser = {
  id: "1",
  username: "tester",
  nickname: "Tester",
  userType: "admin",
  isAdmin: false,
  deptId: "10",
  roleIds: ["2"],
  status: 1,
};

function createPrisma(roles: Array<{ roleId: bigint; dataScope: number }>) {
  return {
    sysUserRole: {
      findMany: vi
        .fn()
        .mockResolvedValue(roles.map((role) => ({ roleId: role.roleId }))),
    },
    sysRole: { findMany: vi.fn().mockResolvedValue(roles) },
    sysRoleDept: { findMany: vi.fn().mockResolvedValue([]) },
    sysDept: { findMany: vi.fn().mockResolvedValue([]) },
  } as any;
}

const cacheHelper = {
  getOrSetVersioned: vi.fn(
    (_key: string, _versionKey: string, factory: () => Promise<unknown>) =>
      factory(),
  ),
};

/** 构造缓存命中场景：BigInt 已被 JSON 序列化为字符串 */
function createCachedScope(
  scopeInfo: { dataScope: number; deptIds: string[] },
  depts: Array<{ deptId: string; ancestors: string }> = [],
) {
  return {
    getOrSetVersioned: vi.fn(
      (key: string, _versionKey: string, factory: () => Promise<unknown>) => {
        if (key === "cache:datascope:1") return Promise.resolve(scopeInfo);
        if (key === "cache:depts:flat") return Promise.resolve(depts);
        return factory();
      },
    ),
  };
}

describe("resolveAndApplyDataScope", () => {
  beforeEach(() => {
    cacheHelper.getOrSetVersioned.mockClear();
  });

  it("管理员不应用数据权限过滤", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      { ...USER, isAdmin: true },
      cacheHelper as any,
      createPrisma([{ roleId: BigInt(2), dataScope: 1 }]),
    );
    expect(where).toEqual({});
  });

  it("无角色时应拒绝全部数据", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      { ...USER, roleIds: [] },
      cacheHelper as any,
      createPrisma([]),
    );
    expect(where).toEqual({ deptId: { in: [] } });
  });

  it("应使用数据库角色，而不是 JWT 中过期的 roleIds", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      { ...USER, roleIds: [] },
      cacheHelper as any,
      createPrisma([{ roleId: BigInt(2), dataScope: 1 }]),
    );
    expect(where).toEqual({});
  });

  it("解析角色数据范围时应只查询 roleId 与 dataScope", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 5 }]);
    const where: Prisma.SysUserWhereInput = {};

    await resolveAndApplyDataScope(where, USER, cacheHelper as any, prisma);

    expect(prisma.sysRole.findMany).toHaveBeenCalledWith({
      where: { roleId: { in: [BigInt(2)] }, status: 1 },
      select: { roleId: true, dataScope: true },
    });
  });

  it("角色已停用（查询为空）时应拒绝全部数据", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([]),
    );
    expect(where).toEqual({ deptId: { in: [] } });
  });

  it("缓存命中时 scope=2 的部门 ID 应还原为 BigInt", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      createCachedScope({ dataScope: 2, deptIds: ["10", "11"] }) as any,
      createPrisma([]),
    );

    expect(where).toEqual({
      deptId: { in: [BigInt(10), BigInt(11)] },
    });
  });

  it("缓存命中时 scope=4 的部门树应还原为 BigInt 并能匹配自身与子部门", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      createCachedScope({ dataScope: 4, deptIds: [] }, [
        { deptId: "10", ancestors: "0" },
        { deptId: "11", ancestors: "0,10" },
        { deptId: "12", ancestors: "0,5" },
      ]) as any,
      createPrisma([]),
    );

    expect(where).toEqual({
      deptId: { in: [BigInt(10), BigInt(11)] },
    });
  });

  it("多个 scope=2 角色应合并部门并集", async () => {
    const prisma = createPrisma([
      { roleId: BigInt(2), dataScope: 2 },
      { roleId: BigInt(3), dataScope: 2 },
    ]);
    prisma.sysRoleDept.findMany.mockResolvedValue([
      { deptId: BigInt(10) },
      { deptId: BigInt(11) },
      { deptId: BigInt(10) },
    ]);

    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(where, USER, cacheHelper as any, prisma);

    expect(where).toEqual({
      deptId: { in: [BigInt(10), BigInt(11)] },
    });
    // 已软删部门的遗留关联不能继续被当成有效数据权限
    expect(prisma.sysRoleDept.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ dept: { deletedAt: null } }),
      }),
    );
  });

  it("scope=3 与 scope=4 混合时应取并集（4 的子部门不能丢失）", async () => {
    const prisma = createPrisma([
      { roleId: BigInt(2), dataScope: 3 },
      { roleId: BigInt(3), dataScope: 4 },
    ]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,10" },
      { deptId: BigInt(12), ancestors: "0,5" },
    ]);

    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(where, USER, cacheHelper as any, prisma);

    expect(where).toEqual({
      deptId: { in: [BigInt(10), BigInt(11)] },
    });
  });

  it("scope=2 与 scope=3 混合时应同时保留自定义部门与本部门", async () => {
    const prisma = createPrisma([
      { roleId: BigInt(2), dataScope: 2 },
      { roleId: BigInt(3), dataScope: 3 },
    ]);
    prisma.sysRoleDept.findMany.mockResolvedValue([{ deptId: BigInt(20) }]);

    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(where, USER, cacheHelper as any, prisma);

    expect(where).toEqual({
      deptId: { in: [BigInt(20), BigInt(10)] },
    });
  });

  it("scope=2 未配置部门且与 scope=4 混合时不应拒绝全部数据", async () => {
    const prisma = createPrisma([
      { roleId: BigInt(2), dataScope: 2 },
      { roleId: BigInt(3), dataScope: 4 },
    ]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,10" },
    ]);

    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(where, USER, cacheHelper as any, prisma);

    expect(where).toEqual({
      deptId: { in: [BigInt(10), BigInt(11)] },
    });
  });

  it("scope=1 与其他范围混合时仍应为全部数据", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([
        { roleId: BigInt(2), dataScope: 1 },
        { roleId: BigInt(3), dataScope: 5 },
      ]),
    );

    expect(where).toEqual({});
  });

  it("scope=5 与 scope=3 混合时应取部门范围", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([
        { roleId: BigInt(2), dataScope: 5 },
        { roleId: BigInt(3), dataScope: 3 },
      ]),
    );

    expect(where).toEqual({
      deptId: { in: [BigInt(10)] },
    });
  });

  it("scope=5 与未配置部门的 scope=2 混合时应保留「仅本人」", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([
        { roleId: BigInt(2), dataScope: 5 },
        { roleId: BigInt(3), dataScope: 2 },
      ]),
    );

    expect(where).toEqual({ userId: BigInt(1) });
  });

  it("角色 dataScope 缺失时应按最小权限（仅本人）处理", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([
        { roleId: BigInt(2), dataScope: undefined as unknown as number },
      ]),
    );
    expect(where).toEqual({ userId: BigInt(1) });
  });

  it("scope=1 的启用角色不添加过滤条件", async () => {
    const where: Prisma.SysUserWhereInput = {};
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([{ roleId: BigInt(2), dataScope: 1 }]),
    );
    expect(where).toEqual({});
  });

  it("scope=5 时应保留调用方的目标 userId，而不是覆盖为当前用户", async () => {
    const where: Prisma.SysUserWhereInput = { userId: BigInt(99) };
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([{ roleId: BigInt(2), dataScope: 5 }]),
    );

    expect(where).toEqual({
      AND: [{ userId: BigInt(99) }, { userId: BigInt(1) }],
    });
  });

  it("显式 deptId 筛选与数据权限 deptId 冲突时应使用 AND 保留两者", async () => {
    const where: Prisma.SysUserWhereInput = { deptId: BigInt(99) };
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([{ roleId: BigInt(2), dataScope: 3 }]),
    );

    expect(where).toEqual({
      AND: [{ deptId: BigInt(99) }, { deptId: { in: [BigInt(10)] } }],
    });
  });

  it("无角色且已有目标条件时应使用 AND 拒绝全部数据", async () => {
    const where: Prisma.SysUserWhereInput = { deptId: BigInt(99) };
    await resolveAndApplyDataScope(
      where,
      USER,
      cacheHelper as any,
      createPrisma([]),
    );

    expect(where).toEqual({
      AND: [{ deptId: BigInt(99) }, { deptId: { in: [] } }],
    });
  });
});

describe("isDeptInDataScope", () => {
  beforeEach(() => {
    cacheHelper.getOrSetVersioned.mockClear();
  });

  it("管理员可访问任意部门", async () => {
    await expect(
      isDeptInDataScope(
        BigInt(999),
        { ...USER, isAdmin: true },
        cacheHelper as any,
        createPrisma([]),
      ),
    ).resolves.toBe(true);
  });

  it("scope=2 仅允许自定义部门列表内的部门", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 2 }]);
    prisma.sysRoleDept.findMany.mockResolvedValue([
      { deptId: BigInt(10) },
      { deptId: BigInt(11) },
    ]);

    await expect(
      isDeptInDataScope(BigInt(11), USER, cacheHelper as any, prisma),
    ).resolves.toBe(true);
    await expect(
      isDeptInDataScope(BigInt(12), USER, cacheHelper as any, prisma),
    ).resolves.toBe(false);
  });

  it("scope=4 允许本部门及子孙部门，拒绝其他部门", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,10" },
      { deptId: BigInt(12), ancestors: "0,5" },
    ]);

    await expect(
      isDeptInDataScope(BigInt(11), USER, cacheHelper as any, prisma),
    ).resolves.toBe(true);
    await expect(
      isDeptInDataScope(BigInt(12), USER, cacheHelper as any, prisma),
    ).resolves.toBe(false);
  });

  it("scope=5 仅允许操作者所在部门", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 5 }]);

    await expect(
      isDeptInDataScope(BigInt(10), USER, cacheHelper as any, prisma),
    ).resolves.toBe(true);
    await expect(
      isDeptInDataScope(BigInt(11), USER, cacheHelper as any, prisma),
    ).resolves.toBe(false);
  });

  it("scope=4 应兼容历史 ancestors 中的前导零", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,010" },
    ]);

    await expect(
      isDeptInDataScope(BigInt(11), USER, cacheHelper as any, prisma),
    ).resolves.toBe(true);
  });

  it("用户无启用角色时应拒绝所有部门", async () => {
    await expect(
      isDeptInDataScope(BigInt(10), USER, cacheHelper as any, createPrisma([])),
    ).resolves.toBe(false);
  });
});

describe("areDeptsInDataScope", () => {
  beforeEach(() => {
    cacheHelper.getOrSetVersioned.mockClear();
  });

  it("空列表不应触发任何查询", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 1 }]);

    await expect(
      areDeptsInDataScope([], USER, cacheHelper as any, prisma),
    ).resolves.toEqual([]);
    expect(prisma.sysUserRole.findMany).not.toHaveBeenCalled();
  });

  it("管理员全部可见", async () => {
    await expect(
      areDeptsInDataScope(
        [BigInt(1), BigInt(2)],
        { ...USER, isAdmin: true },
        cacheHelper as any,
        createPrisma([]),
      ),
    ).resolves.toEqual([true, true]);
  });

  it("scope=2 应一次解析覆盖多个部门", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 2 }]);
    prisma.sysRoleDept.findMany.mockResolvedValue([
      { deptId: BigInt(10) },
      { deptId: BigInt(11) },
    ]);

    await expect(
      areDeptsInDataScope(
        [BigInt(10), BigInt(11), BigInt(12)],
        USER,
        cacheHelper as any,
        prisma,
      ),
    ).resolves.toEqual([true, true, false]);
    // 关键：部门数量增加时查询次数不变
    expect(prisma.sysUserRole.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.sysRoleDept.findMany).toHaveBeenCalledTimes(1);
  });

  it("scope=4 应批量判断本部门及子孙部门", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,10" },
      { deptId: BigInt(12), ancestors: "0,5" },
    ]);

    await expect(
      areDeptsInDataScope(
        [BigInt(10), BigInt(11), BigInt(12)],
        USER,
        cacheHelper as any,
        prisma,
      ),
    ).resolves.toEqual([true, true, false]);
    expect(prisma.sysDept.findMany).toHaveBeenCalledTimes(1);
  });

  it("scope=4 本部门不在部门树缓存中也应允许", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(11), ancestors: "0,10" },
    ]);

    await expect(
      areDeptsInDataScope([BigInt(10)], USER, cacheHelper as any, prisma),
    ).resolves.toEqual([true]);
  });

  it("用户无启用角色时应拒绝所有部门", async () => {
    await expect(
      areDeptsInDataScope(
        [BigInt(10), BigInt(11)],
        USER,
        cacheHelper as any,
        createPrisma([]),
      ),
    ).resolves.toEqual([false, false]);
  });
});

describe("areDeptsInDataScopeInTx", () => {
  it("管理员全部可见且不查询数据库", async () => {
    const tx = createPrisma([]);

    await expect(
      areDeptsInDataScopeInTx(
        [BigInt(1), BigInt(2)],
        { ...USER, isAdmin: true },
        tx,
      ),
    ).resolves.toEqual([true, true]);
    expect(tx.sysUserRole.findMany).not.toHaveBeenCalled();
  });

  it("无启用角色时应 fail-closed 拒绝所有部门", async () => {
    const tx = createPrisma([]);

    await expect(
      areDeptsInDataScopeInTx([BigInt(10)], USER, tx),
    ).resolves.toEqual([false]);
  });

  it("scope=2 应基于事务内角色关联与自定义部门判定", async () => {
    const tx = createPrisma([{ roleId: BigInt(2), dataScope: 2 }]);
    tx.sysRoleDept.findMany.mockResolvedValue([{ deptId: BigInt(10) }]);

    await expect(
      areDeptsInDataScopeInTx([BigInt(10), BigInt(11)], USER, tx),
    ).resolves.toEqual([true, false]);
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(1);
    expect(tx.sysRoleDept.findMany).toHaveBeenCalledTimes(1);
  });

  it("scope=4 每次按事务内 ancestors 判定，不复用旧部门树", async () => {
    const tx = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    tx.sysDept.findMany.mockResolvedValueOnce([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,10" },
    ]);

    await expect(
      areDeptsInDataScopeInTx([BigInt(11)], USER, tx),
    ).resolves.toEqual([true]);

    // 并发管理员已把部门 11 移出 10 的子树
    tx.sysDept.findMany.mockResolvedValueOnce([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,5" },
    ]);

    await expect(
      areDeptsInDataScopeInTx([BigInt(11)], USER, tx),
    ).resolves.toEqual([false]);
    expect(tx.sysDept.findMany).toHaveBeenCalledTimes(2);
  });

  it("scope=4 本部门即使不在事务内部门列表中也应允许", async () => {
    const tx = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    tx.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(11), ancestors: "0,10" },
    ]);

    await expect(
      areDeptsInDataScopeInTx([BigInt(10), BigInt(11)], USER, tx),
    ).resolves.toEqual([true, true]);
  });
});

describe("resolveVisibleDeptIds", () => {
  beforeEach(() => {
    cacheHelper.getOrSetVersioned.mockClear();
  });

  it("管理员应返回 null 表示不限制", async () => {
    await expect(
      resolveVisibleDeptIds(
        { ...USER, isAdmin: true },
        cacheHelper as any,
        createPrisma([]),
      ),
    ).resolves.toBeNull();
  });

  it("scope=2 应返回自定义部门列表", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 2 }]);
    prisma.sysRoleDept.findMany.mockResolvedValue([
      { deptId: BigInt(10) },
      { deptId: BigInt(11) },
    ]);

    await expect(
      resolveVisibleDeptIds(USER, cacheHelper as any, prisma),
    ).resolves.toEqual([BigInt(10), BigInt(11)]);
  });

  it("scope=4 应返回本部门及子孙部门", async () => {
    const prisma = createPrisma([{ roleId: BigInt(2), dataScope: 4 }]);
    prisma.sysDept.findMany.mockResolvedValue([
      { deptId: BigInt(10), ancestors: "0" },
      { deptId: BigInt(11), ancestors: "0,10" },
      { deptId: BigInt(12), ancestors: "0,5" },
    ]);

    await expect(
      resolveVisibleDeptIds(USER, cacheHelper as any, prisma),
    ).resolves.toEqual([BigInt(10), BigInt(11)]);
  });

  it("无角色时应返回空数组", async () => {
    await expect(
      resolveVisibleDeptIds(USER, cacheHelper as any, createPrisma([])),
    ).resolves.toEqual([]);
  });
});

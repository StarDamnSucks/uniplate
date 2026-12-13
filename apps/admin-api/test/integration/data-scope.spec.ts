/**
 * @file 数据权限集成测试
 *
 * 覆盖：使用 Prisma 验证权限过滤 SQL 是否正确生成。
 * L4 的纯函数边界由 system-core 的 data-scope 单测覆盖。
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import { PrismaService } from "@uniplate/server-core";
import { buildDataScopeFilter } from "@uniplate/system-core";
import type { CurrentUser } from "@uniplate/server-core";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

function u(overrides: Partial<CurrentUser> = {}): CurrentUser {
  return {
    id: "42",
    username: "t",
    nickname: "t",
    userType: "s",
    isAdmin: false,
    deptId: "10",
    roleIds: ["1"],
    status: 1,
    ...overrides,
  };
}

// ═══════════════════════════════════════════════════════════════════
// 集成测试：DB 查询验证权限过滤
// ═══════════════════════════════════════════════════════════════════

describe("数据权限集成查询", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const ts = () =>
    `itest_ds_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  beforeAll(async () => {
    app = await createIntegrationApp();
    ({ prisma } = getTestServices(app));
  });

  afterAll(async () => {
    await prisma.sysUser.updateMany({
      where: { username: { startsWith: "itest_ds_" } },
      data: { deletedAt: new Date() },
    });
    await prisma.sysDept.updateMany({
      where: { deptName: { startsWith: "itest_ds_" } },
      data: { deletedAt: new Date() },
    });
    await app?.close();
  });

  it("L1 ALL：admin 用户可查询所有数据", async () => {
    // 创建不同部门的数据
    const dept = await prisma.sysDept.create({
      data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
    });
    await prisma.sysUser.create({
      data: {
        username: ts(),
        nickname: "ds_user",
        password: "h",
        deptId: dept.deptId,
        status: 1,
      },
    });
    // L1 = 所有数据
    const filter = buildDataScopeFilter(u({ isAdmin: true }), 1);
    const count = await prisma.sysUser.count({ where: filter });
    expect(count).toBeGreaterThanOrEqual(1);
  });

  it("L3 OWN_DEPT：仅查询本部门用户", async () => {
    const deptA = await prisma.sysDept.create({
      data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
    });
    const deptB = await prisma.sysDept.create({
      data: { deptName: ts(), ancestors: "0", orderNum: 2, status: 1 },
    });
    // 部门A的用户
    await prisma.sysUser.create({
      data: {
        username: ts(),
        nickname: "deptA",
        password: "h",
        deptId: deptA.deptId,
        status: 1,
      },
    });
    // 部门B的用户
    await prisma.sysUser.create({
      data: {
        username: ts(),
        nickname: "deptB",
        password: "h",
        deptId: deptB.deptId,
        status: 1,
      },
    });

    // 用户属于部门A
    const filter = buildDataScopeFilter(u({ deptId: String(deptA.deptId) }), 3);
    const rows = await prisma.sysUser.findMany({
      where: { ...filter, nickname: { in: ["deptA", "deptB"] } },
      select: { nickname: true },
    });
    // 空集也必须失败：过滤条件拼错时最容易表现为「查不到任何数据」
    expect(rows).toHaveLength(1);
    expect(rows[0]?.nickname).toBe("deptA");
    // 对照：部门B的用户确实存在，只是被数据范围排除
    await expect(
      prisma.sysUser.count({
        where: { nickname: "deptB", deptId: deptB.deptId },
      }),
    ).resolves.toBe(1);
  });

  it("L5 OWN_ONLY：仅查询本人数据", async () => {
    const me = await prisma.sysUser.create({
      data: {
        username: ts(),
        nickname: "myself",
        password: "h",
        status: 1,
      },
    });
    await prisma.sysUser.create({
      data: {
        username: ts(),
        nickname: "other",
        password: "h",
        status: 1,
      },
    });

    const filter = buildDataScopeFilter(u({ id: String(me.userId) }), 5);
    const rows = await prisma.sysUser.findMany({
      where: { ...filter, nickname: { in: ["myself", "other"] } },
      select: { nickname: true },
    });
    // 只应查询到自己；空集不得视为通过
    expect(rows).toHaveLength(1);
    expect(rows[0]?.nickname).toBe("myself");
    // 对照：other 用户确实存在，只是被 userId 过滤排除
    await expect(
      prisma.sysUser.count({ where: { nickname: "other" } }),
    ).resolves.toBeGreaterThanOrEqual(1);
  });
});

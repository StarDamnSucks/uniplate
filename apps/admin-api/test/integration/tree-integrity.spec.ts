/**
 * @file 树结构完整性集成测试
 *
 * 验证数据库层约束：
 * - sys_dept / sys_menu 的 parent_id 不能指向自身
 * - parent_id 指向不存在的节点时拒绝写入
 * - 父子关系形成循环引用时拒绝写入
 */

import { BadRequestException } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { handlePrismaError } from "@uniplate/server-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const prisma = new PrismaClient();
const prefix = "itest_tree_";
const ts = () =>
  `${prefix}${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

describe("树结构完整性", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  /** 从叶子向根删除，配合数据库 BEFORE DELETE 守卫 */
  async function deleteTreeRows(
    table: "sys_dept" | "sys_menu",
    idColumn: "dept_id" | "menu_id",
  ): Promise<void> {
    const rows = await prisma.$queryRawUnsafe<
      Array<{ id: bigint; parentId: bigint }>
    >(
      `SELECT ${idColumn} AS id, parent_id AS "parentId"
         FROM ${table}
        WHERE ${table === "sys_dept" ? "dept_name" : "menu_name"} LIKE '${prefix}%'`,
    );
    const byId = new Map(rows.map((row) => [String(row.id), row]));
    const depthCache = new Map<string, number>();
    const getDepth = (id: string): number => {
      const cached = depthCache.get(id);
      if (cached !== undefined) return cached;
      const row = byId.get(id);
      if (!row) return 0;
      const parentId = String(row.parentId);
      const depth = byId.has(parentId) ? getDepth(parentId) + 1 : 0;
      depthCache.set(id, depth);
      return depth;
    };
    const layers = new Map<number, bigint[]>();
    for (const row of rows) {
      const depth = getDepth(String(row.id));
      const layer = layers.get(depth) ?? [];
      layer.push(row.id);
      layers.set(depth, layer);
    }
    for (const depth of [...layers.keys()].sort((a, b) => b - a)) {
      const ids = layers.get(depth) ?? [];
      if (ids.length > 0) {
        await prisma.$executeRawUnsafe(
          `DELETE FROM ${table} WHERE ${idColumn} IN (${ids.join(",")})`,
        );
      }
    }
  }

  afterAll(async () => {
    await deleteTreeRows("sys_menu", "menu_id");
    await deleteTreeRows("sys_dept", "dept_id");
    await prisma.$disconnect();
  });

  it("部门父节点不存在时应拒绝", async () => {
    await expect(
      prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: BigInt(999999999),
          ancestors: "0",
          orderNum: 0,
          status: 1,
        },
      }),
    ).rejects.toThrow(/父部门不存在/);
  });

  it("软删除的父节点应视为不存在", async () => {
    const parent = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysDept.update({
      where: { deptId: parent.deptId },
      data: { deletedAt: new Date() },
    });

    await expect(
      prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: parent.deptId,
          ancestors: `0,${parent.deptId}`,
          orderNum: 0,
          status: 1,
        },
      }),
    ).rejects.toThrow(/父部门不存在/);
  });

  it("存在活跃子部门时禁止软删除部门", async () => {
    const parent = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: parent.deptId,
        ancestors: `0,${parent.deptId}`,
        orderNum: 0,
        status: 1,
      },
    });

    await expect(
      prisma.sysDept.update({
        where: { deptId: parent.deptId },
        data: { deletedAt: new Date() },
      }),
    ).rejects.toThrow(/存在子部门/);
  });

  it("父节点已软删除时禁止恢复子节点", async () => {
    const parent = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    const child = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: parent.deptId,
        ancestors: `0,${parent.deptId}`,
        orderNum: 0,
        status: 1,
      },
    });

    await prisma.sysDept.update({
      where: { deptId: child.deptId },
      data: { deletedAt: new Date() },
    });
    await prisma.sysDept.update({
      where: { deptId: parent.deptId },
      data: { deletedAt: new Date() },
    });

    await expect(
      prisma.sysDept.update({
        where: { deptId: child.deptId },
        data: { deletedAt: null },
      }),
    ).rejects.toThrow(/父部门不存在，不能恢复/);

    const menuParent = await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 0,
        parentId: BigInt(0),
        orderNum: 0,
        status: 1,
      },
    });
    const menuChild = await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 1,
        parentId: menuParent.menuId,
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysMenu.update({
      where: { menuId: menuChild.menuId },
      data: { deletedAt: new Date() },
    });
    await prisma.sysMenu.update({
      where: { menuId: menuParent.menuId },
      data: { deletedAt: new Date() },
    });

    await expect(
      prisma.sysMenu.update({
        where: { menuId: menuChild.menuId },
        data: { deletedAt: null },
      }),
    ).rejects.toThrow(/父菜单不存在，不能恢复/);
  });

  it("父节点活跃时恢复子节点应成功", async () => {
    const parent = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    const child = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: parent.deptId,
        ancestors: `0,${parent.deptId}`,
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysDept.update({
      where: { deptId: child.deptId },
      data: { deletedAt: new Date() },
    });

    const restored = await prisma.sysDept.update({
      where: { deptId: child.deptId },
      data: { deletedAt: null },
    });
    expect(restored.deletedAt).toBeNull();

    const root = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysDept.update({
      where: { deptId: root.deptId },
      data: { deletedAt: new Date() },
    });

    const restoredRoot = await prisma.sysDept.update({
      where: { deptId: root.deptId },
      data: { deletedAt: null },
    });
    expect(restoredRoot.deletedAt).toBeNull();
  });

  it("UPDATE 到不存在的父部门应拒绝", async () => {
    const dept = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });

    await expect(
      prisma.sysDept.update({
        where: { deptId: dept.deptId },
        data: { parentId: BigInt(999999999) },
      }),
    ).rejects.toThrow(/父部门不存在/);
  });

  it("三节点环应拒绝", async () => {
    const a = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    const b = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: a.deptId,
        ancestors: `0,${a.deptId}`,
        orderNum: 0,
        status: 1,
      },
    });
    const c = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: b.deptId,
        ancestors: `0,${a.deptId},${b.deptId}`,
        orderNum: 0,
        status: 1,
      },
    });

    await expect(
      prisma.sysDept.update({
        where: { deptId: a.deptId },
        data: { parentId: c.deptId },
      }),
    ).rejects.toThrow(/循环/);
  });

  it("部门循环与自指应拒绝", async () => {
    const a = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    const b = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: a.deptId,
        ancestors: `0,${a.deptId}`,
        orderNum: 0,
        status: 1,
      },
    });

    await expect(
      prisma.sysDept.update({
        where: { deptId: a.deptId },
        data: { parentId: b.deptId },
      }),
    ).rejects.toThrow(/循环/);

    await expect(
      prisma.sysDept.update({
        where: { deptId: a.deptId },
        data: { parentId: a.deptId },
      }),
    ).rejects.toThrow();
  });

  it("菜单软删除父节点后禁止新增子菜单", async () => {
    const parent = await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 0,
        parentId: BigInt(0),
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysMenu.update({
      where: { menuId: parent.menuId },
      data: { deletedAt: new Date() },
    });

    await expect(
      prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 1,
          parentId: parent.menuId,
          orderNum: 0,
          status: 1,
        },
      }),
    ).rejects.toThrow(/父菜单不存在/);
  });

  it("存在活跃子菜单时禁止软删除菜单", async () => {
    const parent = await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 0,
        parentId: BigInt(0),
        orderNum: 0,
        status: 1,
      },
    });
    await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 1,
        parentId: parent.menuId,
        orderNum: 0,
        status: 1,
      },
    });

    await expect(
      prisma.sysMenu.update({
        where: { menuId: parent.menuId },
        data: { deletedAt: new Date() },
      }),
    ).rejects.toThrow(/存在子菜单/);
  });

  it("菜单父节点不存在、循环与自指应拒绝", async () => {
    await expect(
      prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          parentId: BigInt(999999999),
          orderNum: 0,
          status: 1,
        },
      }),
    ).rejects.toThrow(/父菜单不存在/);

    const a = await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 0,
        parentId: BigInt(0),
        orderNum: 0,
        status: 1,
      },
    });
    const b = await prisma.sysMenu.create({
      data: {
        menuName: ts(),
        menuType: 1,
        parentId: a.menuId,
        orderNum: 0,
        status: 1,
      },
    });

    await expect(
      prisma.sysMenu.update({
        where: { menuId: a.menuId },
        data: { parentId: b.menuId },
      }),
    ).rejects.toThrow(/循环/);

    await expect(
      prisma.sysMenu.update({
        where: { menuId: a.menuId },
        data: { parentId: a.menuId },
      }),
    ).rejects.toThrow();
  });

  it("真实数据库约束错误应映射为 400", async () => {
    const error = await prisma.sysDept
      .create({
        data: {
          deptName: ts(),
          parentId: BigInt(999999999),
          ancestors: "0",
          orderNum: 0,
          status: 1,
        },
      })
      .then(() => null)
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect(() => handlePrismaError(error)).toThrow(BadRequestException);
    expect(() => handlePrismaError(error)).toThrow("数据完整性约束校验失败");
  });

  it("并发互设父节点应只成功一个", async () => {
    const a = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });
    const b = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });

    const results = await Promise.allSettled([
      prisma.sysDept.update({
        where: { deptId: a.deptId },
        data: { parentId: b.deptId },
      }),
      prisma.sysDept.update({
        where: { deptId: b.deptId },
        data: { parentId: a.deptId },
      }),
    ]);

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    const rejectedReason = rejected[0]?.reason;
    if (rejectedReason === undefined) {
      throw new Error("期望恰好有一个事务因环检测被拒绝");
    }
    expect(String(rejectedReason)).toMatch(/循环/);
  });

  it("并发父删除与子插入应只成功一个", async () => {
    const parent = await prisma.sysDept.create({
      data: {
        deptName: ts(),
        parentId: BigInt(0),
        ancestors: "0",
        orderNum: 0,
        status: 1,
      },
    });

    const results = await Promise.allSettled([
      prisma.sysDept.update({
        where: { deptId: parent.deptId },
        data: { deletedAt: new Date() },
      }),
      prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: parent.deptId,
          ancestors: `0,${parent.deptId}`,
          orderNum: 0,
          status: 1,
        },
      }),
    ]);

    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    expect(rejected).toHaveLength(1);
    const rejectedReason = rejected[0]?.reason;
    if (rejectedReason === undefined) {
      throw new Error("期望恰好有一个事务因父部门约束被拒绝");
    }
    expect(String(rejectedReason)).toMatch(/存在子部门|父部门不存在/);
  });
});

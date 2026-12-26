/**
 * @file 菜单管理集成测试 (Testcontainers + Full NestJS App)
 *
 * DTO: parentId 为 string, routerName/path 可选。
 * 仅 GET /sys-menus/tree（树形），无分页列表端点。
 *
 * 覆盖：树形 CRUD / 排序 / 父子关系约束 / 三种菜单类型 / 软删除
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import { PrismaService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

describe("菜单管理集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const ts = () =>
    `itest_menu_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma } = getTestServices(app));
  });
  afterAll(async () => {
    // 软删除守卫会拒绝仍有活跃子节点的父节点，按 parent 链深度倒序逐层软删除
    const rows = await prisma.sysMenu.findMany({
      where: { menuName: { startsWith: "itest_menu_" } },
      select: { menuId: true, parentId: true },
    });
    const byId = new Map(rows.map((row) => [String(row.menuId), row]));
    const depthCache = new Map<string, number>();
    const getDepth = (id: string): number => {
      const cached = depthCache.get(id);
      if (cached !== undefined) return cached;
      const row = byId.get(id);
      if (!row) return 0;
      const parentKey = String(row.parentId);
      const depth = byId.has(parentKey) ? getDepth(parentKey) + 1 : 0;
      depthCache.set(id, depth);
      return depth;
    };
    const layers = new Map<number, bigint[]>();
    for (const row of rows) {
      const depth = getDepth(String(row.menuId));
      const layer = layers.get(depth) ?? [];
      layer.push(row.menuId);
      layers.set(depth, layer);
    }
    for (const depth of [...layers.keys()].sort((a, b) => b - a)) {
      const layer = layers.get(depth);
      if (!layer) continue;
      await prisma.sysMenu.updateMany({
        where: { menuId: { in: layer } },
        data: { deletedAt: new Date() },
      });
    }
    await app?.close();
  });

  // ===================================================================
  // Create
  // ===================================================================

  describe("POST /sys-menus", () => {
    it("创建目录菜单（type=0, parentId='0'）", async () => {
      const r = await request(app.getHttpServer()).post("/sys-menus").send({
        menuName: ts(),
        menuType: 0,
        orderNum: 1,
        parentId: "0",
        status: 1,
      });
      expect(r.status).toBe(201);
      expect(r.body.data.menuId).toBeDefined();
    });

    it("创建子菜单（type=1，含 path + permission）", async () => {
      const p = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .post("/sys-menus")
        .send({
          menuName: ts(),
          menuType: 1,
          orderNum: 1,
          parentId: String(p.menuId),
          permission: "test:menu:list",
          path: "/test/sub",
          status: 1,
        });
      expect(r.status).toBe(201);
    });

    it("创建按钮（type=2）", async () => {
      const p = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 1,
          orderNum: 1,
          parentId: 0n,
          permission: "test:btn:list",
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .post("/sys-menus")
        .send({
          menuName: ts(),
          menuType: 2,
          orderNum: 1,
          parentId: String(p.menuId),
          permission: "test:btn:add",
          status: 1,
        });
      expect(r.status).toBe(201);
    });

    it("缺少 menuName→400", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-menus")
        .send({ menuType: 0 });
      expect(r.status).toBe(400);
    });

    it("sort orderNum 影响显示排序", async () => {
      const prefix = ts();
      await request(app.getHttpServer())
        .post("/sys-menus")
        .send({
          menuName: `${prefix}_a`,
          menuType: 0,
          orderNum: 99,
          parentId: "0",
          status: 1,
        });
      await request(app.getHttpServer())
        .post("/sys-menus")
        .send({
          menuName: `${prefix}_b`,
          menuType: 0,
          orderNum: 1,
          parentId: "0",
          status: 1,
        });
      const r = await request(app.getHttpServer()).get("/sys-menus/tree");
      expect(r.status).toBe(200);
      expect(Array.isArray(r.body.data)).toBe(true);
      const matching = r.body.data.filter((m: any) =>
        m.menuName?.startsWith(prefix),
      );
      expect(matching.length).toBeGreaterThanOrEqual(2);
      // orderNum 小的应排在前面
      const idxA = matching.findIndex(
        (m: any) => m.menuName === `${prefix}_a`,
      );
      const idxB = matching.findIndex(
        (m: any) => m.menuName === `${prefix}_b`,
      );
      expect(idxA).toBeGreaterThanOrEqual(0);
      expect(idxB).toBeGreaterThanOrEqual(0);
      expect(idxB).toBeLessThan(idxA);
    });
  });

  // ===================================================================
  // Tree Query
  // ===================================================================

  describe("GET /sys-menus/tree", () => {
    beforeAll(async () => {
      const p = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 1,
          orderNum: 1,
          parentId: p.menuId,
          permission: "tree:child:list",
          status: 1,
        },
      });
    });

    it("返回树形结构", async () => {
      const r = await request(app.getHttpServer()).get("/sys-menus/tree");
      expect(r.status).toBe(200);
      expect(Array.isArray(r.body.data)).toBe(true);
    });

    it("按 menuType 筛选", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-menus/tree")
        .query({ menuType: 0 });
      expect(r.status).toBe(200);
    });
  });

  describe("GET /sys-menus", () => {
    it("返回包含停用和按钮菜单的完整树", async () => {
      const disabledButton = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 2,
          orderNum: 1,
          parentId: 0n,
          status: 0,
          permission: "itest:menu:add",
        },
      });

      const r = await request(app.getHttpServer()).get("/sys-menus");
      expect(r.status).toBe(200);

      const found = (r.body.data as Array<Record<string, unknown>>).find(
        (item) =>
          String(item["menuId"]) === String(disabledButton["menuId"]),
      );
      expect(found).toMatchObject({ menuType: 2, status: 0 });
    });
  });

  // ===================================================================
  // Update
  // ===================================================================

  describe("PATCH /sys-menus/:id", () => {
    it("更新菜单名称成功", async () => {
      const m = await prisma.sysMenu.create({
        data: {
          menuName: "旧名称",
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .patch(`/sys-menus/${m.menuId}`)
        .send({ menuName: "新名称" });
      expect(r.status).toBe(200);
    });

    it("更新 orderNum 成功", async () => {
      const m = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .patch(`/sys-menus/${m.menuId}`)
        .send({ orderNum: 999 });
      expect(r.status).toBe(200);
      const updated = await prisma.sysMenu.findUnique({
        where: { menuId: m.menuId },
      });
      expect(updated?.orderNum).toBe(999);
    });

    it("不存在→404", async () => {
      const r = await request(app.getHttpServer())
        .patch("/sys-menus/99999999")
        .send({ menuName: "x" });
      expect(r.status).toBe(404);
    });

    it("有子菜单的节点改为按钮类型→400 且类型不变", async () => {
      const parent = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 1,
          orderNum: 1,
          parentId: parent.menuId,
          status: 1,
        },
      });

      const r = await request(app.getHttpServer())
        .patch(`/sys-menus/${parent.menuId}`)
        .send({ menuType: 2 });
      expect(r.status).toBe(400);
      const updated = await prisma.sysMenu.findUnique({
        where: { menuId: parent.menuId },
      });
      expect(updated?.menuType).toBe(0);
    });

    it("无子菜单的节点可以改为按钮类型", async () => {
      const m = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 1,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });

      const r = await request(app.getHttpServer())
        .patch(`/sys-menus/${m.menuId}`)
        .send({ menuType: 2 });
      expect(r.status).toBe(200);
      const updated = await prisma.sysMenu.findUnique({
        where: { menuId: m.menuId },
      });
      expect(updated?.menuType).toBe(2);
    });
  });

  // ===================================================================
  // 并发：停用父节点 vs 移动子菜单
  // ===================================================================

  describe("并发：停用父节点与移动子菜单", () => {
    const sleep = (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms));

    /** 等待请求阻塞在菜单树 advisory lock 上，避免依赖固定睡眠时间 */
    async function waitForMenuTreeLockWaiter() {
      for (let i = 0; i < 100; i++) {
        const rows = await prisma.$queryRaw<Array<{ count: number }>>`
          SELECT count(*)::int AS count
          FROM pg_locks l
          JOIN pg_database d ON d.oid = l.database
          WHERE d.datname = current_database()
            AND l.locktype = 'advisory'
            AND NOT l.granted
        `;
        if ((rows[0]?.count ?? 0) >= 1) return;
        await sleep(50);
      }
      throw new Error("等待菜单树 advisory lock 阻塞超时");
    }

    it("停用父节点提交后，等待中的移动应重新校验并拒绝", async () => {
      const parent = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      const child = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });

      // 模拟停用事务：持有菜单树 advisory lock 并把父节点改为停用，暂不提交
      let releaseDisable!: () => void;
      const disableGate = new Promise<void>((resolve) => {
        releaseDisable = resolve;
      });
      let markDisabled!: () => void;
      const disabling = new Promise<void>((resolve) => {
        markDisabled = resolve;
      });
      const disableTx = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT 1 AS locked
            FROM (SELECT pg_advisory_xact_lock(hashtext('sys_menu_tree')::bigint)) AS lock
          `;
          await tx.sysMenu.update({
            where: { menuId: parent.menuId },
            data: { status: 0 },
          });
          markDisabled();
          await disableGate;
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
      await disabling;

      // 停用事务提交前发出移动：修复后应在拿锁阶段等待，提交后再读取父节点状态
      const moving = request(app.getHttpServer())
        .patch(`/sys-menus/${child.menuId}`)
        .send({ parentId: String(parent.menuId) })
        .then((res) => res);
      try {
        await waitForMenuTreeLockWaiter();
      } finally {
        releaseDisable();
        await disableTx;
      }
      const response = await moving;

      expect(response.status).toBe(400);
      expect(response.body.message).toContain("不能把菜单移动到已停用的父菜单下");
      const moved = await prisma.sysMenu.findUnique({
        where: { menuId: child.menuId },
      });
      expect(moved?.parentId).toBe(0n);
    });
  });

  // ===================================================================
  // Delete (Soft Delete)
  // ===================================================================

  describe("DELETE /sys-menus/:id", () => {
    it("软删除后 Prisma 查不到", async () => {
      const m = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      await request(app.getHttpServer()).delete(`/sys-menus/${m.menuId}`);
      const f = await prisma.sysMenu.findUnique({
        where: { menuId: m.menuId },
      });
      expect(f).toBeNull();
    });

    it("删除不存在的菜单返回 404", async () => {
      const r = await request(app.getHttpServer()).delete("/sys-menus/99999999");
      expect(r.status).toBe(404);
      // 菜单域抛领域码而不是通用 404：ERROR_CODES.MENU_NOT_FOUND (14001)
      expect(r.body.code).toBe(14001);
    });
  });

  // ===================================================================
  // Parent-Child Relationship Constraints
  // ===================================================================

  describe("父子关系约束", () => {
    it("子菜单的 parentId 指向父菜单", async () => {
      const parent = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      const child = await prisma.sysMenu.create({
        data: {
          menuName: ts(),
          menuType: 1,
          orderNum: 1,
          parentId: parent.menuId,
          permission: "child:test:list",
          status: 1,
        },
      });
      expect(child.parentId).toBe(parent.menuId);
    });

    it("顶层菜单 parentId=0", async () => {
      const r = await request(app.getHttpServer()).post("/sys-menus").send({
        menuName: ts(),
        menuType: 0,
        orderNum: 1,
        parentId: "0",
        status: 1,
      });
      expect(r.status).toBe(201);
      const menu = await prisma.sysMenu.findFirst({
        where: { menuId: BigInt(r.body.data.menuId) },
      });
      expect(menu?.parentId).toBe(0n);
    });
  });
});

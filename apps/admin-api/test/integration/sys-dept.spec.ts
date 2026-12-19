/**
 * @file 部门管理集成测试 (Testcontainers + Full NestJS App)
 *
 * DTO: 无 ancestors, parentId 为 string。
 *
 * 覆盖：树形 CRUD / 父部门约束 / 用户关联检查 / 软删除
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

describe("部门管理集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const ts = () =>
    `itest_dept_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma } = getTestServices(app));
  });
  afterAll(async () => {
    // 软删除守卫会拒绝仍有活跃子节点的父节点，按 parent 链深度倒序逐层软删除
    const rows = await prisma.sysDept.findMany({
      where: { deptName: { startsWith: "itest_dept_" } },
      select: { deptId: true, parentId: true },
    });
    const byId = new Map(rows.map((row) => [String(row.deptId), row]));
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
      const depth = getDepth(String(row.deptId));
      const layer = layers.get(depth) ?? [];
      layer.push(row.deptId);
      layers.set(depth, layer);
    }
    for (const depth of [...layers.keys()].sort((a, b) => b - a)) {
      const layer = layers.get(depth);
      if (!layer) continue;
      await prisma.sysDept.updateMany({
        where: { deptId: { in: layer } },
        data: { deletedAt: new Date() },
      });
    }
    await app?.close();
  });

  // ===================================================================
  // Create
  // ===================================================================

  describe("POST /sys-depts", () => {
    it("创建根部门 (parentId='0')", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-depts")
        .send({ deptName: ts(), parentId: "0", orderNum: 1, status: 1 });
      expect(r.status).toBe(201);
    });

    it("创建子部门（parentId 指向父部门）", async () => {
      const p = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      const r = await request(app.getHttpServer())
        .post("/sys-depts")
        .send({
          deptName: ts(),
          parentId: String(p.deptId),
          orderNum: 1,
          status: 1,
        });
      expect(r.status).toBe(201);
      // 验证子部门的 parentId 正确
      const child = await prisma.sysDept.findFirst({
        where: { parentId: p.deptId },
      });
      expect(child).toBeTruthy();
    });

    it("包含 leader/phone/email 应成功", async () => {
      const r = await request(app.getHttpServer()).post("/sys-depts").send({
        deptName: ts(),
        parentId: "0",
        orderNum: 1,
        status: 1,
        leader: "张三",
        phone: "13800138000",
        email: "dept@test.com",
      });
      expect(r.status).toBe(201);
    });

    it("缺少 deptName → 400", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-depts")
        .send({ orderNum: 1 });
      expect(r.status).toBe(400);
    });

    it("parentId 指向不存在的部门返回 400", async () => {
      const r = await request(app.getHttpServer()).post("/sys-depts").send({
        deptName: ts(),
        parentId: "99999999",
        orderNum: 1,
        status: 1,
      });
      expect(r.status).toBe(400);
    });
  });

  // ===================================================================
  // Query
  // ===================================================================

  describe("GET /sys-depts", () => {
    it("查询部门列表返回 200", async () => {
      const r = await request(app.getHttpServer()).get("/sys-depts");
      expect(r.status).toBe(200);
    });
  });

  describe("GET /sys-depts/:id/sensitive", () => {
    it("列表掩码联系方式，敏感字段接口返回完整值", async () => {
      // 必须走 API 创建：直接写库不会失效部门树缓存，列表读到的仍是旧树
      const created = await request(app.getHttpServer())
        .post("/sys-depts")
        .send({
          deptName: ts(),
          parentId: "0",
          orderNum: 1,
          status: 1,
          leader: "张三",
          phone: "13800138000",
          email: "dept@example.com",
        });
      expect(created.status).toBe(201);
      const deptId = created.body.data.deptId;

      const list = await request(app.getHttpServer()).get("/sys-depts");
      const findDept = (nodes: any[]): any => {
        for (const node of nodes) {
          if (String(node.deptId) === String(deptId)) return node;
          const child = findDept(node.children ?? []);
          if (child) return child;
        }
        return undefined;
      };
      const row = findDept(list.body.data);
      expect(row).toBeTruthy();
      expect(row.phone).toBe("138****8000");
      expect(row.email).toBe("d***@example.com");
      // 负责人姓名不属于需要隐藏的联系方式
      expect(row.leaderName).toBe("张三");

      const reveal = await request(app.getHttpServer()).get(
        `/sys-depts/${deptId}/sensitive`,
      );
      expect(reveal.status).toBe(200);
      expect(reveal.body.data.fields).toEqual({
        phone: "13800138000",
        email: "dept@example.com",
      });

      const missing = await request(app.getHttpServer()).get(
        "/sys-depts/999999999/sensitive",
      );
      expect(missing.status).toBe(404);
    });
  });

  // ===================================================================
  // Update
  // ===================================================================

  describe("PATCH /sys-depts/:id", () => {
    it("更新部门名称成功", async () => {
      const d = await prisma.sysDept.create({
        data: { deptName: "旧部门", ancestors: "0", orderNum: 1, status: 1 },
      });
      const r = await request(app.getHttpServer())
        .patch(`/sys-depts/${d.deptId}`)
        .send({ deptName: "新部门" });
      expect(r.status).toBe(200);
    });

    it("合法移动部门：提升为根部门并同步子孙 ancestors", async () => {
      // A → B → C 三层结构，验证 updateChildAncestors 的 CYCLE CTE 与触发器放行路径
      const a = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      const b = await prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: a.deptId,
          ancestors: `0,${a.deptId}`,
          orderNum: 1,
          status: 1,
        },
      });
      const c = await prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: b.deptId,
          ancestors: `0,${a.deptId},${b.deptId}`,
          orderNum: 1,
          status: 1,
        },
      });

      expect(b.ancestors).toBe(`0,${a.deptId}`);
      expect(c.ancestors).toBe(`0,${a.deptId},${b.deptId}`);

      const r = await request(app.getHttpServer())
        .patch(`/sys-depts/${b.deptId}`)
        .send({ parentId: "0" });
      expect(r.status).toBe(200);

      const movedB = await prisma.sysDept.findUnique({
        where: { deptId: b.deptId },
      });
      const movedC = await prisma.sysDept.findUnique({
        where: { deptId: c.deptId },
      });
      expect(movedB?.parentId).toBe(BigInt(0));
      expect(movedB?.ancestors).toBe("0");
      expect(movedC?.ancestors).toBe(`0,${b.deptId}`);
    });

    it("移动到非根父部门应重算更深子树 ancestors", async () => {
      const p1 = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      const p2 = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      const a = await prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: p1.deptId,
          ancestors: `0,${p1.deptId}`,
          orderNum: 1,
          status: 1,
        },
      });
      const b = await prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: a.deptId,
          ancestors: `0,${p1.deptId},${a.deptId}`,
          orderNum: 1,
          status: 1,
        },
      });
      const c = await prisma.sysDept.create({
        data: {
          deptName: ts(),
          parentId: b.deptId,
          ancestors: `0,${p1.deptId},${a.deptId},${b.deptId}`,
          orderNum: 1,
          status: 1,
        },
      });

      const res = await request(app.getHttpServer())
        .patch(`/sys-depts/${b.deptId}`)
        .send({ parentId: String(p2.deptId) });

      expect(res.status).toBe(200);

      const movedC = await prisma.sysDept.findUnique({
        where: { deptId: c.deptId },
      });
      expect(movedC?.ancestors).toBe(`0,${p2.deptId},${b.deptId}`);
    });

    it("不存在→404", async () => {
      const r = await request(app.getHttpServer())
        .patch("/sys-depts/99999999")
        .send({ deptName: "x" });
      expect(r.status).toBe(404);
    });
  });

  // ===================================================================
  // Delete (Soft Delete) + User Association Check
  // ===================================================================

  describe("DELETE /sys-depts/:id", () => {
    it("软删除后 Prisma 查不到", async () => {
      const d = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      await request(app.getHttpServer()).delete(`/sys-depts/${d.deptId}`);
      const f = await prisma.sysDept.findUnique({
        where: { deptId: d.deptId },
      });
      expect(f).toBeNull();
    });

    it("删除不存在的部门返回 404", async () => {
      const r = await request(app.getHttpServer()).delete("/sys-depts/99999999");
      expect(r.status).toBe(404);
      expect(r.body.code).toBe(10004);
    });

    it("有用户的部门删除返回 409", async () => {
      const d = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      // 创建关联用户
      await prisma.sysUser.create({
        data: {
          username: ts(),
          nickname: "部门用户",
          password: "h",
          deptId: d.deptId,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer()).delete(
        `/sys-depts/${d.deptId}`,
      );
      // 有用户关联时应拒绝删除
      expect(r.status).toBe(409);
    });
  });
});

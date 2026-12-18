/**
 * @file 角色管理集成测试 (Testcontainers + Full NestJS App)
 *
 * CreateRoleDto: 无 menuIds/deptIds 字段，权限分配通过单独接口。
 * Controller 无 GET /:id 端点。
 *
 * 覆盖：CRUD / 权限分配 / 数据权限分配 / 软删除 / roleKey 唯一约束
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import { PrismaService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

const roleDtoKeys = Object.keys(
  JSON.parse(
    readFileSync(resolve(__dirname, "../../../../api-swagger.json"), "utf8"),
  ).components.schemas.RoleResponseDto.properties,
).sort();

/** 响应 key 必须与 RoleResponseDto 完全一致（多字段/少字段都失败） */
function expectRoleResponseKeys(row: unknown) {
  expect(Object.keys(row as Record<string, unknown>).sort()).toEqual(
    roleDtoKeys,
  );
}

describe("角色管理集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const ts = () =>
    `itest_role_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  /**
   * 等待指定数量的会话阻塞在角色行锁上
   *
   * 用 pg_stat_activity 而不是固定 sleep，避免并发用例在慢机器上偶发失败。
   */
  async function waitForRoleLockWaiters(expected: number) {
    for (let i = 0; i < 100; i++) {
      const rows = await prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND query LIKE '%sys_role%'
      `;
      if ((rows[0]?.count ?? 0) >= expected) return;
      await sleep(50);
    }
    throw new Error("等待角色行锁阻塞超时");
  }

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma } = getTestServices(app));
  });
  afterAll(async () => {
    await prisma.sysRole.updateMany({
      where: { roleName: { startsWith: "itest_role_" } },
      data: { deletedAt: new Date() },
    });
    await prisma.sysDept.updateMany({
      where: { deptName: { startsWith: "itest_role_dept_" } },
      data: { deletedAt: new Date() },
    });
    await app?.close();
  });

  // ===================================================================
  // Create
  // ===================================================================

  describe("POST /sys-roles", () => {
    it("创建基本角色应成功", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-roles")
        .send({
          roleName: ts(),
          roleKey: `rk_${ts()}`,
          roleSort: 1,
          status: 1,
        });
      expect(r.status).toBe(201);
      expect(r.body.data.roleId).toBeDefined();
      expectRoleResponseKeys(r.body.data);
    });

    it("含 dataScope=2 应成功", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-roles")
        .send({
          roleName: ts(),
          roleKey: `rk_${ts()}`,
          roleSort: 2,
          status: 1,
          dataScope: 2,
        });
      expect(r.status).toBe(201);
    });

    it("dataScope 默认值应为 5", async () => {
      const rk = `rk_${ts()}`;
      await request(app.getHttpServer()).post("/sys-roles").send({
        roleName: ts(),
        roleKey: rk,
        roleSort: 1,
        status: 1,
      });
      const role = await prisma.sysRole.findFirst({
        where: { roleKey: rk },
      });
      expect(role?.dataScope).toBe(5);
    });

    it("重复 roleKey→409", async () => {
      const k = `rk_${ts()}`;
      await request(app.getHttpServer())
        .post("/sys-roles")
        .send({ roleName: "A", roleKey: k, roleSort: 1, status: 1 });
      const r = await request(app.getHttpServer())
        .post("/sys-roles")
        .send({ roleName: "B", roleKey: k, roleSort: 2, status: 1 });
      expect(r.status).toBe(409);
    });

    it("缺少字段→400", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-roles")
        .send({ roleName: "缺" });
      expect(r.status).toBe(400);
    });

    it("超长角色名→400", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-roles")
        .send({
          roleName: "x".repeat(200),
          roleKey: `rk_${ts()}`,
          roleSort: 1,
          status: 1,
        });
      expect(r.status).toBe(400);
    });
  });

  // ===================================================================
  // List
  // ===================================================================

  describe("GET /sys-roles", () => {
    beforeAll(async () => {
      await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_list_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
    });

    it("分页 rows+total", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-roles")
        .query({ pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data).toHaveProperty("rows");
      expect(r.body.data).toHaveProperty("total");
    });

    it("列表响应不包含生成列 roleKeySearch", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-roles")
        .query({ pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data.rows.length).toBeGreaterThan(0);
      for (const row of r.body.data.rows) {
        expect(row).not.toHaveProperty("roleKeySearch");
        expectRoleResponseKeys(row);
      }
    });

    it("按名称搜索", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-roles")
        .query({ roleName: "itest_role_", pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
    });

    it("按 roleKey 搜索", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-roles")
        .query({ roleKey: "rk_", pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
    });
  });

  // ===================================================================
  // Update
  // ===================================================================

  describe("PATCH /sys-roles/:id", () => {
    it("更新名称成功", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: "旧",
          roleKey: `rk_upd_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .patch(`/sys-roles/${role.roleId}`)
        .send({ roleName: "新名称" });
      expect(r.status).toBe(200);
      expectRoleResponseKeys(r.body.data);
    });

    it("更新 dataScope 成功", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_ds_${ts()}`,
          roleSort: 1,
          dataScope: 1,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .patch(`/sys-roles/${role.roleId}`)
        .send({ dataScope: 3 });
      expect(r.status).toBe(200);
      const updated = await prisma.sysRole.findUnique({
        where: { roleId: role.roleId },
      });
      expect(updated?.dataScope).toBe(3);
    });

    it("不存在→404", async () => {
      const r = await request(app.getHttpServer())
        .patch("/sys-roles/99999999")
        .send({ roleName: "x" });
      expect(r.status).toBe(404);
    });
  });

  // ===================================================================
  // Delete (Soft Delete)
  // ===================================================================

  describe("DELETE /sys-roles/:id", () => {
    it("软删除后 Prisma 查不到", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_del_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
      await request(app.getHttpServer()).delete(`/sys-roles/${role.roleId}`);
      const f = await prisma.sysRole.findUnique({
        where: { roleId: role.roleId },
      });
      expect(f).toBeNull();
    });

    it("删除不存在的角色返回 404", async () => {
      const r = await request(app.getHttpServer()).delete("/sys-roles/99999999");
      expect(r.status).toBe(404);
      expect(r.body.code).toBe(10004);
    });
  });

  // ===================================================================
  // Permission Assignment (菜单权限)
  // ===================================================================

  describe("菜单权限分配", () => {
    it("GET /sys-roles/:id/menus 返回已分配菜单ID", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_pm_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
      const menu = await prisma.sysMenu.create({
        data: {
          menuName: `pm_${ts()}`,
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      // 先分配权限
      await prisma.sysRoleMenu.create({
        data: { roleId: role.roleId, menuId: menu.menuId },
      });
      const r = await request(app.getHttpServer()).get(
        `/sys-roles/${role.roleId}/menus`,
      );
      expect(r.status).toBe(200);
      expect(r.body.data).toBeDefined();
    });

    it("PUT /sys-roles/:id/menus 分配菜单权限", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_put_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
      const menu1 = await prisma.sysMenu.create({
        data: {
          menuName: `pm1_${ts()}`,
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });
      const menu2 = await prisma.sysMenu.create({
        data: {
          menuName: `pm2_${ts()}`,
          menuType: 1,
          orderNum: 2,
          parentId: 0n,
          permission: "test:list",
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .put(`/sys-roles/${role.roleId}/menus`)
        .send({ menuIds: [String(menu1.menuId), String(menu2.menuId)] });
      expect(r.status).toBe(200);
      const count = await prisma.sysRoleMenu.count({
        where: { roleId: role.roleId },
      });
      expect(count).toBe(2);
    });
  });

  // ===================================================================
  // Data Scope (数据权限)
  // ===================================================================

  describe("数据权限（dataScope）", () => {
    it("dataScope=1 全部数据权限", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_ds1_${ts()}`,
          roleSort: 1,
          dataScope: 1,
          status: 1,
        },
      });
      expect(role.dataScope).toBe(1);
    });

    it("应分配、查询角色自定义部门并去重", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_ds2_${ts()}`,
          roleSort: 1,
          dataScope: 2,
          status: 1,
        },
      });
      const dept = await prisma.sysDept.create({
        data: {
          deptName: `itest_role_dept_${Date.now()}`,
          parentId: BigInt(0),
          ancestors: "0",
          status: 1,
        },
      });
      const deptId = String(dept.deptId);

      const put = await request(app.getHttpServer())
        .put(`/sys-roles/${role.roleId}/depts`)
        .send({ deptIds: [deptId, deptId] });
      expect(put.status).toBe(200);

      const get = await request(app.getHttpServer()).get(
        `/sys-roles/${role.roleId}/depts`,
      );
      expect(get.status).toBe(200);
      expect(get.body.data).toEqual([deptId]);

      const count = await prisma.sysRoleDept.count({
        where: { roleId: role.roleId },
      });
      expect(count).toBe(1);
    });

    it("创建角色时可直接携带 deptIds", async () => {
      const dept = await prisma.sysDept.create({
        data: {
          deptName: `itest_role_dept_${Date.now()}_create`,
          parentId: BigInt(0),
          ancestors: "0",
          status: 1,
        },
      });

      const res = await request(app.getHttpServer())
        .post("/sys-roles")
        .send({
          roleName: ts(),
          roleKey: `rk_ds2_create_${ts()}`,
          roleSort: 1,
          dataScope: 2,
          status: 1,
          deptIds: [String(dept.deptId)],
        });
      expect(res.status).toBe(201);

      const count = await prisma.sysRoleDept.count({
        where: { roleId: BigInt(res.body.data.roleId) },
      });
      expect(count).toBe(1);
    });

    it("分配不存在的部门应返回 400", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_ds2bad_${ts()}`,
          roleSort: 1,
          dataScope: 2,
          status: 1,
        },
      });

      const put = await request(app.getHttpServer())
        .put(`/sys-roles/${role.roleId}/depts`)
        .send({ deptIds: ["999999"] });
      expect(put.status).toBe(400);
    });

    it("dataScope=5 仅本人数据", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_ds5_${ts()}`,
          roleSort: 1,
          dataScope: 5,
          status: 1,
        },
      });
      expect(role.dataScope).toBe(5);
    });
  });

  // ===================================================================
  // 并发：删除角色 vs 分配授权
  // ===================================================================

  describe("并发删除与授权", () => {
    it("删除事务未提交时，分配菜单/部门应等待并在删除后返回 404", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_race_${ts()}`,
          roleSort: 1,
          dataScope: 2,
          status: 1,
        },
      });
      const menu = await prisma.sysMenu.create({
        data: {
          menuName: `race_${ts()}`,
          menuType: 0,
          orderNum: 1,
          parentId: 0n,
          status: 1,
        },
      });

      // 模拟角色删除事务：锁定角色行并软删，直到 release 前不提交
      let releaseDelete!: () => void;
      const deleteGate = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });
      const deleting = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT role_id FROM sys_role
          WHERE role_id = ${role.roleId}
          FOR UPDATE
        `;
        await tx.sysRole.update({
          where: { roleId: role.roleId },
          data: { deletedAt: new Date() },
        });
        markLocked();
        await deleteGate;
      });
      await locked;

      // 两个授权请求都在删除事务提交前发出，应阻塞在角色行锁上
      const menuRequest = request(app.getHttpServer())
        .put(`/sys-roles/${role.roleId}/menus`)
        .send({ menuIds: [String(menu.menuId)] })
        .then((res) => res);
      const deptRequest = request(app.getHttpServer())
        .put(`/sys-roles/${role.roleId}/depts`)
        .send({ deptIds: [] })
        .then((res) => res);
      await waitForRoleLockWaiters(2);

      releaseDelete();
      await deleting;
      const [menuRes, deptRes] = await Promise.all([menuRequest, deptRequest]);

      // 删除先提交 → 行锁查询查不到未删除角色 → 404，而不是外键/写入错误 500
      expect(menuRes.status).toBe(404);
      expect(deptRes.status).toBe(404);
      expect(
        await prisma.sysRoleMenu.count({ where: { roleId: role.roleId } }),
      ).toBe(0);
      expect(
        await prisma.sysRoleDept.count({ where: { roleId: role.roleId } }),
      ).toBe(0);
    });
  });
});

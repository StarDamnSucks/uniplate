/**
 * @file 用户管理集成测试（使用 SQL Fixtures）
 *
 * 展示如何使用 SQL fixture 加载器来初始化测试数据。
 * 与 sys-user.spec.ts 相比，本文件使用预定义的 SQL fixtures，
 * 而不是在测试中动态创建数据。
 *
 * 优势：
 * 1. 测试数据更清晰、可维护
 * 2. 测试执行更快（批量 INSERT 比逐条创建快）
 * 3. 测试数据与代码分离
 * 4. 可以复用相同的测试数据集
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";
import {
  loadBaseFixtures,
  resetDatabase,
  createTestUser,
  createTestRole,
} from "./helpers/sql-fixture";

describe("用户管理集成测试（SQL Fixtures）", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma, redis } = getTestServices(app));

    // 加载基础测试数据
    await loadBaseFixtures(prisma);
  });

  afterAll(async () => {
    // 重置数据库（清理数据 + 重置序列）
    await resetDatabase(prisma, redis);
    await app?.close();
  });

  // ===================================================================
  // 使用预定义 Fixtures 的测试
  // ===================================================================

  describe("使用预定义用户数据", () => {
    it("查询用户列表应包含预定义用户", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ pageNum: 1, pageSize: 10 });

      expect(r.status).toBe(200);
      expect(r.body.data.rows.length).toBeGreaterThanOrEqual(4);

      // 验证预定义用户存在
      const usernames = r.body.data.rows.map(
        (u: any) => u.username,
      );
      expect(usernames).toContain("test_user1");
      expect(usernames).toContain("test_user2");
      expect(usernames).toContain("test_admin");
    });

    it("按状态筛选应返回正确结果", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ status: 1, pageNum: 1, pageSize: 10 });

      expect(r.status).toBe(200);
      // 先断言非空：否则筛选条件整体失效（返回空数组）也会全绿
      expect(r.body.data.rows.length).toBeGreaterThan(0);
      // 所有返回的用户状态都应该是 1
      for (const user of r.body.data.rows) {
        expect(user.status).toBe(1);
      }
    });

    it("按部门筛选应返回正确结果", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ deptId: 101, pageNum: 1, pageSize: 10 });

      expect(r.status).toBe(200);
      // 先断言非空，避免过滤条件失效时「空数组恒真」
      expect(r.body.data.rows.length).toBeGreaterThan(0);
      // 所有返回的用户都应该属于技术部
      for (const user of r.body.data.rows) {
        expect(user.deptId).toBe("101");
      }
    });
  });

  // ===================================================================
  // 使用动态创建数据的测试
  // ===================================================================

  describe("动态创建测试数据", () => {
    it("创建用户应成功", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "dynamic_user_1",
          nickname: "动态用户1",
          password: "Str0ngPass123",
        });

      expect(r.status).toBe(201);
      expect(r.body.data.userId).toBeDefined();
    });

    it("创建带角色的用户应成功", async () => {
      // 使用辅助函数创建角色
      const role = await createTestRole(prisma, {
        roleName: "动态测试角色",
        roleKey: "dynamic_test_role",
        menuIds: ["101", "102"],
      });

      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "dynamic_user_2",
          nickname: "动态用户2",
          password: "Str0ngPass123",
          roleIds: [String(role.roleId)],
        });

      expect(r.status).toBe(201);

      // 验证用户角色关联
      const userRole = await prisma.sysUserRole.findFirst({
        where: { userId: BigInt(r.body.data.userId) },
      });
      expect(userRole).toBeTruthy();
      expect(userRole?.roleId).toBe(role.roleId);
    });

    it("创建重复用户名应返回 409", async () => {
      // 先创建一个用户
      await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "duplicate_user",
          nickname: "重复用户",
          password: "Str0ngPass123",
        });

      // 再次创建相同用户名
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "duplicate_user",
          nickname: "重复用户2",
          password: "Str0ngPass123",
        });

      expect(r.status).toBe(409);
    });
  });

  // ===================================================================
  // 使用预定义日志数据的测试
  // ===================================================================

  describe("使用预定义日志数据", () => {
    it("查询操作日志应包含预定义数据", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/operations")
        .query({ pageNum: 1, pageSize: 10 });

      expect(r.status).toBe(200);
      expect(r.body.data.rows.length).toBeGreaterThanOrEqual(5);
    });

    it("查询登录日志应包含预定义数据", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/logins")
        .query({ pageNum: 1, pageSize: 10 });

      expect(r.status).toBe(200);
      expect(r.body.data.rows.length).toBeGreaterThanOrEqual(6);
    });

    it("按状态筛选登录日志应返回正确结果", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-logs/logins")
        .query({ status: 0, pageNum: 1, pageSize: 10 });

      expect(r.status).toBe(200);
      // 先断言非空，避免筛选失效时空数组恒真
      expect(r.body.data.rows.length).toBeGreaterThan(0);
      for (const log of r.body.data.rows) {
        expect(log.status).toBe(0);
      }
    });
  });

  // ===================================================================
  // 软删除测试
  // ===================================================================

  describe("软删除验证", () => {
    it("删除用户后列表查询不到", async () => {
      // 创建测试用户
      const user = await createTestUser(prisma, {
        username: "delete_test_user",
        nickname: "删除测试",
        password: "Str0ngPass123",
      });

      // 删除用户
      await request(app.getHttpServer()).delete(
        `/sys-users/${user.userId}`,
      );

      // 查询用户列表
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ username: "delete_test_user", pageNum: 1, pageSize: 10 });

      expect(r.body.data.total).toBe(0);
    });

    it("删除用户后数据库中 deletedAt 非空", async () => {
      // 创建测试用户
      const user = await createTestUser(prisma, {
        username: "soft_delete_user",
        nickname: "软删除测试",
        password: "Str0ngPass123",
      });

      // 删除用户
      await request(app.getHttpServer()).delete(
        `/sys-users/${user.userId}`,
      );

      // 查询数据库（绕过 Prisma 软删除过滤）
      const rows = (await prisma.$queryRawUnsafe(
        `SELECT deleted_at FROM sys_user WHERE user_id = $1`,
        user.userId,
      )) as Array<{ deleted_at: Date | null }>;

      expect(rows[0]?.deleted_at).toBeTruthy();
    });
  });
});

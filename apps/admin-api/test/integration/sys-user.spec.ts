/**
 * @file 用户管理集成测试 (Testcontainers + Full NestJS App)
 *
 * Controller 无 GET /:id 端点；详情通过列表查询 + 直接 Prisma 验证。
 * DTO: roleIds 为 string[], deptId 为 string。
 *
 * 覆盖：CRUD / 软删除 / 唯一约束 / 角色关联 / 密码加密 / 批量操作
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import { PrismaService, type CurrentUser } from "@uniplate/server-core";
import { SysUserService } from "@uniplate/system-core";
import { ControllersModule } from "@/controllers.module";
import { TEST_USER } from "../helpers/mock-jwt-guard";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

/**
 * 等待出现对 sys_user 的行锁等待
 *
 * 用于制造确定性的 TOCTOU 竞态：另一个事务先更新目标行并持有锁，
 * 本断言确认业务写入已经阻塞在行锁上，再放行对方提交。
 */
async function waitForUserRowLockWait(
  prisma: PrismaService,
): Promise<void> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const rows = await prisma.$queryRaw<Array<{ count: number }>>`
      SELECT count(*)::int AS count
      FROM pg_stat_activity
      WHERE datname = current_database()
        AND wait_event_type = 'Lock'
        AND query LIKE 'UPDATE%'
        AND query LIKE '%sys_user%'
    `;
    if ((rows[0]?.count ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("等待 sys_user 行锁超时");
}

describe("用户管理集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const ts = () =>
    `itest_usr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const sfix = `_s_${Date.now()}`;

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma } = getTestServices(app));
  });
  afterAll(async () => {
    await prisma.sysUser.updateMany({
      where: { username: { startsWith: "itest_usr_" } },
      data: { deletedAt: new Date() },
    });
    await prisma.sysDept.updateMany({
      where: { deptName: { startsWith: "itest_usr_" } },
      data: { deletedAt: new Date() },
    });
    // 清理关联的角色数据
    await prisma.sysRole.updateMany({
      where: { roleKey: { startsWith: "rk_usr_" } },
      data: { deletedAt: new Date() },
    });
    await app?.close();
  });

  // ===================================================================
  // Create
  // ===================================================================

  describe("POST /sys-users", () => {
    it("创建用户应返回 userId", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: ts(), nickname: "测", password: "ValidPass123" });
      expect(r.status).toBe(201);
      expect(r.body.data.userId).toBeDefined();
    });

    it("含邮箱应成功", async () => {
      const r = await request(app.getHttpServer()).post("/sys-users").send({
        username: ts(),
        nickname: "全",
        password: "ValidPass123",
        email: "a@b.com",
      });
      expect(r.status).toBe(201);
    });

    it("含角色应成功（roleIds: string[]）", async () => {
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_usr_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: ts(),
          nickname: "R",
          password: "ValidPass123",
          roleIds: [String(role.roleId)],
        });
      expect(r.status).toBe(201);
      // 验证 user-role 关联表有记录
      const ur = await prisma.sysUserRole.findFirst({
        where: { roleId: role.roleId },
      });
      expect(ur).toBeTruthy();
    });

    it("重复用户名→409", async () => {
      const u = ts();
      await request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: u, nickname: "A", password: "ValidPass123" });
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: u, nickname: "B", password: "ValidPass123" });
      expect(r.status).toBe(409);
    });

    it("缺少字段→400", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: "t" });
      expect(r.status).toBe(400);
    });

    it("密码密文存储（非明文）", async () => {
      const uname = ts();
      await request(app.getHttpServer())
        .post("/sys-users")
        .send({ username: uname, nickname: "P", password: "Secret123" });
      const u = await prisma.sysUser.findFirst({
        where: { username: uname },
      });
      expect(u!.password).not.toBe("Secret123");
      expect(u!.password).toMatch(/^\$argon2id\$/);
    });

    it("密码不含数字或字母→400", async () => {
      const onlyLetters = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: ts(),
          nickname: "弱密码",
          password: "abcdefgh",
        });
      expect(onlyLetters.status).toBe(400);

      const onlyDigits = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: ts(),
          nickname: "弱密码",
          password: "12345678",
        });
      expect(onlyDigits.status).toBe(400);

      const commonPassword = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: ts(),
          nickname: "弱密码",
          password: "password123",
        });
      expect(commonPassword.status).toBe(400);
    });

    it("超长用户名→400", async () => {
      const r = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username: "x".repeat(100),
          nickname: "超长",
          password: "ValidPass123",
        });
      expect(r.status).toBe(400);
    });
  });

  // ===================================================================
  // List
  // ===================================================================

  describe("GET /sys-users", () => {
    beforeAll(async () => {
      for (let i = 1; i <= 5; i++) {
        await prisma.sysUser.create({
          data: {
            username: `itest_usr${sfix}_${i}`,
            nickname: `L${i}`,
            password: "h",
            status: i <= 4 ? 1 : 0,
          },
        });
      }
    });

    it("分页 rows+total", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data).toHaveProperty("rows");
      expect(r.body.data).toHaveProperty("total");
    });

    it("按用户名搜索≥5", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ username: `itest_usr${sfix}`, pageNum: 1, pageSize: 10 });
      expect(r.body.data.total).toBeGreaterThanOrEqual(5);
    });

    it("按状态筛选", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ status: 1, pageNum: 1, pageSize: 50 });
      expect(r.status).toBe(200);
      // 先断言非空：筛选条件失效返回空数组时循环会恒真
      expect(r.body.data.rows.length).toBeGreaterThan(0);
      for (const row of r.body.data.rows) {
        expect(row.status).toBe(1);
      }
    });

    it("按 email 搜索", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ email: "test", pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(200);
      expect(r.body.data).toHaveProperty("rows");
    });

    it("按白名单字段排序", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({
          username: `itest_usr${sfix}`,
          sortField: "username",
          sortOrder: "asc",
          pageNum: 1,
          pageSize: 10,
        });
      expect(r.status).toBe(200);
      const names: string[] = r.body.data.rows.map(
        (row: { username: string }) => row.username,
      );
      expect(names.length).toBeGreaterThanOrEqual(5);
      expect(names).toEqual([...names].sort());
    });

    it("白名单外排序字段→400", async () => {
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ sortField: "password", pageNum: 1, pageSize: 10 });
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ data: null });
      expect(r.body.message).toContain("不支持的排序字段");
    });
  });

  // ===================================================================
  // Sensitive fields
  // ===================================================================

  describe("GET /sys-users/:id/sensitive", () => {
    it("列表掩码 PII，敏感字段接口返回完整值并写审计", async () => {
      const username = ts();
      const created = await request(app.getHttpServer())
        .post("/sys-users")
        .send({
          username,
          nickname: "敏感字段",
          password: "ValidPass123",
          email: "alice@example.com",
          phoneNumber: "13800138000",
        });
      expect(created.status).toBe(201);
      const userId = created.body.data.userId as string;
      // 写入响应同样只返回掩码值
      expect(created.body.data.email).toBe("a***@example.com");

      const list = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ keyword: username, pageNum: 1, pageSize: 10 });
      const row = list.body.data.rows.find(
        (item: { userId: string }) => item.userId === userId,
      );
      expect(row.email).toBe("a***@example.com");
      expect(row.phoneNumber).toBe("138****8000");

      const reveal = await request(app.getHttpServer()).get(
        `/sys-users/${userId}/sensitive`,
      );
      expect(reveal.status).toBe(200);
      expect(reveal.body.data.fields).toEqual({
        email: "alice@example.com",
        phoneNumber: "13800138000",
        loginIp: null,
      });

      // 审计由服务端读取路径写入：操作日志里能找到本次查看
      const audit = await prisma.sysOperationLog.findFirst({
        where: {
          requestModule: "敏感信息查看",
          operationParam: { contains: `"targetId":"${userId}"` },
        },
        orderBy: { operationId: "desc" },
      });
      expect(audit).toBeTruthy();
      expect(audit?.username).toBe(TEST_USER.username);
      // 审计里不落明文
      expect(audit?.operationParam).not.toContain("alice@example.com");
      expect(audit?.operationResult).not.toContain("alice@example.com");

      const single = await request(app.getHttpServer())
        .get(`/sys-users/${userId}/sensitive`)
        .query({ field: "email" });
      expect(single.body.data.fields).toEqual({ email: "alice@example.com" });

      const invalid = await request(app.getHttpServer())
        .get(`/sys-users/${userId}/sensitive`)
        .query({ field: "password" });
      expect(invalid.status).toBe(400);

      const missing = await request(app.getHttpServer()).get(
        "/sys-users/999999999/sensitive",
      );
      expect(missing.status).toBe(404);
    });
  });

  // ===================================================================
  // Update
  // ===================================================================

  describe("PATCH /sys-users/:id", () => {
    it("更新昵称成功", async () => {
      const u = await prisma.sysUser.create({
        data: { username: ts(), nickname: "旧", password: "h", status: 1 },
      });
      const r = await request(app.getHttpServer())
        .patch(`/sys-users/${u.userId}`)
        .send({ nickname: "新" });
      expect(r.status).toBe(200);
    });

    it("更新角色关联（替换 roleIds）", async () => {
      const u = await prisma.sysUser.create({
        data: {
          username: ts(),
          nickname: "角色更新",
          password: "h",
          status: 1,
        },
      });
      const role1 = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_usr_${ts()}`,
          roleSort: 1,
          status: 1,
        },
      });
      const role2 = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_usr_${ts()}`,
          roleSort: 2,
          status: 1,
        },
      });
      // 分配两个角色
      const r = await request(app.getHttpServer())
        .patch(`/sys-users/${u.userId}`)
        .send({ roleIds: [String(role1.roleId), String(role2.roleId)] });
      expect(r.status).toBe(200);
      const count = await prisma.sysUserRole.count({
        where: { userId: u.userId },
      });
      expect(count).toBe(2);
    });

    it("不存在→404", async () => {
      const r = await request(app.getHttpServer())
        .patch("/sys-users/99999999")
        .send({ nickname: "x" });
      expect(r.status).toBe(404);
    });
  });

  // ===================================================================
  // Batch operations
  // ===================================================================

  describe("批量操作", () => {
    async function createUsers(count: number) {
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const r = await request(app.getHttpServer())
          .post("/sys-users")
          .send({ username: ts(), nickname: `批量${i}`, password: "ValidPass123" });
        expect(r.status, `创建用户失败: ${JSON.stringify(r.body)}`).toBe(201);
        ids.push(String(r.body.data.userId));
      }
      return ids;
    }

    /**
     * 等待指定数量的会话阻塞在 sys_user 行锁上
     *
     * 用 pg_stat_activity 而不是固定 sleep，避免并发用例在慢机器上偶发失败。
     */
    async function waitForUserLockWaiters(expected: number) {
      for (let i = 0; i < 100; i++) {
        const rows = await prisma.$queryRaw<Array<{ count: number }>>`
          SELECT count(*)::int AS count
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND query LIKE '%sys_user%'
        `;
        if ((rows[0]?.count ?? 0) >= expected) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("等待用户行锁阻塞超时");
    }

    it("并发删除其中一名用户时应整体回滚并返回 404", async () => {
      const [keptId, deletedId] = await createUsers(2);
      if (keptId === undefined || deletedId === undefined) {
        throw new Error("创建用户失败：未返回用户 ID");
      }
      // 显式置为启用，便于断言失败回滚后状态未被修改
      await prisma.sysUser.updateMany({
        where: { userId: { in: [BigInt(keptId), BigInt(deletedId)] } },
        data: { status: 1 },
      });
      const before = await prisma.sysUser.findUnique({
        where: { userId: BigInt(keptId) },
        select: { authVersion: true },
      });

      // 模拟并发删除事务：锁定 kept 用户行并软删另一用户，
      // 直到 release 前不提交，保证批量请求的前置检查能看到两个用户
      let releaseDelete!: () => void;
      const deleteGate = new Promise<void>((resolve) => {
        releaseDelete = resolve;
      });
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });
      const deleting = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT user_id FROM sys_user
            WHERE user_id = ${BigInt(keptId)}
            FOR UPDATE
          `;
          await tx.sysUser.update({
            where: { userId: BigInt(deletedId) },
            data: { deletedAt: new Date() },
          });
          markLocked();
          await deleteGate;
        },
        { timeout: 30_000 },
      );
      await locked;

      const statusRequest = request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: [keptId, deletedId], status: 0 })
        // supertest 的 Test 是惰性的：转成 Promise 才会真正发出请求
        .then((res) => res);
      // 等到请求进入写入阶段并被行锁阻塞，再让删除事务提交
      await waitForUserLockWaiters(1);

      releaseDelete();
      await deleting;
      const res = await statusRequest;

      // 删除先提交 → 批量写入只命中一行 → 整个事务回滚，kept 用户状态不变
      expect(res.status).toBe(404);
      const kept = await prisma.sysUser.findUnique({
        where: { userId: BigInt(keptId) },
        select: { status: true, authVersion: true },
      });
      expect(kept?.status).toBe(1);
      // 停用会递增 authVersion，回滚后也必须保持原值
      expect(kept?.authVersion).toBe(before?.authVersion);
    });

    it("批量停用/启用应更新状态并撤销 Refresh Token", async () => {
      const ids = await createUsers(2);

      const disabled = await request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: ids.map(String), status: 0 });
      expect(disabled.status).toBe(200);
      expect(disabled.body.data.count).toBe(2);

      const rows = await prisma.sysUser.findMany({
        where: { userId: { in: ids.map(BigInt) } },
        select: { status: true, refreshTokenHash: true },
      });
      expect(rows.every((row) => row.status === 0)).toBe(true);
      expect(rows.every((row) => row.refreshTokenHash === null)).toBe(true);

      const enabled = await request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: ids.map(String), status: 1 });
      expect(enabled.status).toBe(200);
      const enabledRows = await prisma.sysUser.findMany({
        where: { userId: { in: ids.map(BigInt) } },
        select: { status: true },
      });
      expect(enabledRows.every((row) => row.status === 1)).toBe(true);
    });

    it("批量删除应逻辑删除用户", async () => {
      const ids = await createUsers(2);

      const r = await request(app.getHttpServer())
        .delete("/sys-users/batch")
        .send({ ids: ids.map(String) });
      expect(r.status).toBe(200);
      expect(r.body.data.count).toBe(2);

      const rows = (await (prisma as any).$queryRawUnsafe(
        `SELECT deleted_at FROM sys_user WHERE user_id = ANY($1::bigint[])`,
        ids.map(BigInt),
      )) as Array<{ deleted_at: Date | null }>;
      expect(rows).toHaveLength(2);
      expect(rows.every((row) => row.deleted_at)).toBe(true);
    });

    it("批量停用当前登录用户应返回 400", async () => {
      const r = await request(app.getHttpServer())
        .patch("/sys-users/batch/status")
        .send({ ids: [TEST_USER.id], status: 0 });
      expect(r.status).toBe(400);
    });
  });

  // ===================================================================
  // Delete (Soft Delete)
  // ===================================================================

  describe("DELETE /sys-users/:id", () => {
    it("软删除后 deletedAt 非空", async () => {
      const u = await prisma.sysUser.create({
        data: { username: ts(), nickname: "删", password: "h", status: 1 },
      });
      await request(app.getHttpServer()).delete(`/sys-users/${u.userId}`);
      const rows = (await (prisma as any).$queryRawUnsafe(
        `SELECT deleted_at FROM sys_user WHERE user_id = $1`,
        u.userId,
      )) as Array<{ deleted_at: Date | null }>;
      expect(rows[0]?.deleted_at).toBeTruthy();
    });

    it("软删除后列表查询不到", async () => {
      const u = await prisma.sysUser.create({
        data: { username: ts(), nickname: "软删", password: "h", status: 1 },
      });
      await request(app.getHttpServer()).delete(`/sys-users/${u.userId}`);
      const r = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ username: u.username, pageNum: 1, pageSize: 10 });
      expect(r.body.data.total).toBe(0);
    });

    it("删除不存在用户→404", async () => {
      const r = await request(app.getHttpServer()).delete(
        "/sys-users/99999999",
      );
      expect(r.status).toBe(404);
    });
  });

  // ===================================================================
  // 并发授权边界（真实事务）
  // ===================================================================

  describe("并发授权边界", () => {
    it("检查后被移出数据范围时更新应失败且不落库", async () => {
      const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const deptIn = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      const deptOut = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 2, status: 1 },
      });
      const operator = await prisma.sysUser.create({
        data: {
          username: ts(),
          nickname: "op",
          password: "h",
          deptId: deptIn.deptId,
          status: 1,
        },
      });
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_usr_${suffix}`,
          roleSort: 1,
          status: 1,
          // 本部门数据范围，仅能看到 deptIn
          dataScope: 3,
        },
      });
      await prisma.sysUserRole.create({
        data: { userId: operator.userId, roleId: role.roleId },
      });
      const target = await prisma.sysUser.create({
        data: {
          username: ts(),
          nickname: "before",
          password: "h",
          deptId: deptIn.deptId,
          status: 1,
        },
      });
      const operatorUser: CurrentUser = {
        id: String(operator.userId),
        username: operator.username,
        nickname: operator.nickname,
        userType: "admin",
        isAdmin: false,
        deptId: String(deptIn.deptId),
        roleIds: [String(role.roleId)],
        status: 1,
      };
      const userService = app.get(SysUserService);

      // 另一个事务把目标移出操作者的数据范围，先不提交以持有行锁
      let moved!: () => void;
      const movedPromise = new Promise<void>((resolve) => {
        moved = resolve;
      });
      let release!: () => void;
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve;
      });
      const mover = prisma.$transaction(
        async (tx) => {
          await tx.sysUser.update({
            where: { userId: target.userId },
            data: { deptId: deptOut.deptId },
          });
          moved();
          await releasePromise;
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
      await movedPromise;

      // 前置检查仍读到旧的已提交部门（deptIn），随后写入阻塞在行锁上
      const pending = userService.update(
        target.userId,
        { nickname: "after" },
        operatorUser,
      );
      // 先挂结果处理器，避免等待失败时留下未处理的 Promise 拒绝
      const settled = pending.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await waitForUserRowLockWait(prisma);
      } finally {
        release();
      }
      await mover;

      const outcome = await settled;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(String(outcome.error)).toContain("用户不存在或无权操作");
      }
      const after = await prisma.sysUser.findUnique({
        where: { userId: target.userId },
      });
      expect(after?.nickname).toBe("before");
      expect(after?.deptId).toBe(deptOut.deptId);
    });

    /** 构造 dataScope=3 的操作者与目标用户，供删除竞态用例复用 */
    async function createDeleteScopeFixture() {
      const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const deptIn = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 1, status: 1 },
      });
      const deptOut = await prisma.sysDept.create({
        data: { deptName: ts(), ancestors: "0", orderNum: 2, status: 1 },
      });
      const operator = await prisma.sysUser.create({
        data: {
          username: ts(),
          nickname: "op",
          password: "h",
          deptId: deptIn.deptId,
          status: 1,
        },
      });
      const role = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_usr_${suffix}`,
          roleSort: 1,
          status: 1,
          dataScope: 3,
        },
      });
      await prisma.sysUserRole.create({
        data: { userId: operator.userId, roleId: role.roleId },
      });
      const target = await prisma.sysUser.create({
        data: {
          username: ts(),
          nickname: "before",
          password: "h",
          deptId: deptIn.deptId,
          status: 1,
        },
      });
      await prisma.sysUserRole.create({
        data: { userId: target.userId, roleId: role.roleId },
      });
      const operatorUser: CurrentUser = {
        id: String(operator.userId),
        username: operator.username,
        nickname: operator.nickname,
        userType: "admin",
        isAdmin: false,
        deptId: String(deptIn.deptId),
        roleIds: [String(role.roleId)],
        status: 1,
      };
      return { deptIn, deptOut, role, target, operatorUser };
    }

    it("检查后被移出数据范围时删除应失败且不落库", async () => {
      const { deptOut, target, operatorUser } =
        await createDeleteScopeFixture();
      const userService = app.get(SysUserService);

      let moved!: () => void;
      const movedPromise = new Promise<void>((resolve) => {
        moved = resolve;
      });
      let release!: () => void;
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve;
      });
      const mover = prisma.$transaction(
        async (tx) => {
          await tx.sysUser.update({
            where: { userId: target.userId },
            data: { deptId: deptOut.deptId },
          });
          moved();
          await releasePromise;
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
      await movedPromise;

      const pending = userService.remove(target.userId, operatorUser);
      const settled = pending.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await waitForUserRowLockWait(prisma);
      } finally {
        release();
      }
      await mover;

      const outcome = await settled;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(String(outcome.error)).toContain("用户不存在或无权操作");
      }
      const after = await prisma.sysUser.findUnique({
        where: { userId: target.userId },
      });
      expect(after?.deptId).toBe(deptOut.deptId);
      expect(after?.deletedAt).toBeNull();
      expect(after?.username).toBe(target.username);
    });

    it("检查后目标被并发提升角色时删除应失败且整体回滚", async () => {
      const { role, target, operatorUser } =
        await createDeleteScopeFixture();
      const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const higherRole = await prisma.sysRole.create({
        data: {
          roleName: ts(),
          roleKey: `rk_usr_${suffix}`,
          roleSort: 2,
          status: 1,
          dataScope: 3,
        },
      });
      const userService = app.get(SysUserService);

      let promoted!: () => void;
      const promotedPromise = new Promise<void>((resolve) => {
        promoted = resolve;
      });
      let release!: () => void;
      const releasePromise = new Promise<void>((resolve) => {
        release = resolve;
      });
      // 角色变更事务同样先写用户行持有行锁，再写角色关联
      const promoter = prisma.$transaction(
        async (tx) => {
          await tx.sysUser.update({
            where: { userId: target.userId },
            data: { nickname: "promoted" },
          });
          await tx.sysUserRole.create({
            data: { userId: target.userId, roleId: higherRole.roleId },
          });
          promoted();
          await releasePromise;
        },
        { timeout: 15_000, maxWait: 5_000 },
      );
      await promotedPromise;

      const pending = userService.remove(target.userId, operatorUser);
      const settled = pending.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      try {
        await waitForUserRowLockWait(prisma);
      } finally {
        release();
      }
      await promoter;

      const outcome = await settled;
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) {
        expect(String(outcome.error)).toContain(
          "无权操作角色权限高于自己的用户",
        );
      }
      const after = await prisma.sysUser.findUnique({
        where: { userId: target.userId },
      });
      expect(after?.deletedAt).toBeNull();
      expect(after?.nickname).toBe("promoted");
      expect(after?.username).toBe(target.username);
      const roles = await prisma.sysUserRole.findMany({
        where: { userId: target.userId },
      });
      expect(roles.map((r) => String(r.roleId)).sort()).toEqual(
        [role.roleId, higherRole.roleId].map(String).sort(),
      );
    });
  });
});

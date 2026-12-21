/**
 * @file 认证模块集成测试 (Testcontainers + Full NestJS App)
 *
 * 关键点：
 * - MAX_LOGIN_ATTEMPTS = 10，超限后锁定 1800 秒
 * - refresh 需要 cookieParser 中间件（已在 integration-app.ts 注册）
 * - login 返回 { data: { accessToken } } 格式（经 ResponseTransformInterceptor 包装）
 * - CSRF 双重提交 Cookie 校验
 * - 密码哈希存储（bcrypt 旧格式兼容，登录后升级为 Argon2id）
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect, vi } from "vitest";
import request from "supertest";
import * as bcrypt from "bcryptjs";
import { PrismaService } from "@uniplate/server-core";
import { RedisService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

const TEST_PW = "Test123456";
const MAX_ATTEMPTS = 10;

describe("认证模块集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let hash: string;
  /** userId=1 的原始状态（用于 afterAll 还原，避免跨文件副作用） */
  let originalUserState: { deleted_at: Date | null; status: number } | null =
    null;
  /** 本文件是否新建了 userId=1（若是则 afterAll 删除） */
  let createdMockUser = false;
  const ts = Date.now();

  beforeAll(async () => {
    app = await createIntegrationApp({ modules: [ControllersModule] });
    ({ prisma, redis } = getTestServices(app));
    hash = await bcrypt.hash(TEST_PW, 10);

    // 记录 userId=1 的原始状态：本文件为了 MockJwtGuard（固定注入 userId=1）
    // 需要临时复活该行，但不应对其他测试文件留下副作用。
    const original = await prisma.$queryRaw<
      Array<{ deleted_at: Date | null; status: number }>
    >`SELECT deleted_at, status FROM sys_user WHERE user_id = 1`;
    originalUserState = original[0] ?? null;

    // 其他测试可能软删除 userId=1；软删除扩展会让 upsert 的 where 匹配不到而转为 create，
    // 从而触发 user_id 唯一冲突。先用原生 SQL 恢复该行的 deleted_at/status。
    await prisma.$executeRaw`UPDATE sys_user SET deleted_at = NULL, status = 1 WHERE user_id = 1`;

    // MockJwtGuard 固定注入 userId=1；确保该用户存在，避免测试文件顺序影响 /auth/me。
    // 软删除模型禁用 upsert（语义歧义），这里显式 find + create。
    const existingUser = await prisma.sysUser.findUnique({
      where: { userId: BigInt(1) },
      select: { userId: true },
    });
    if (!existingUser) {
      createdMockUser = true;
      await prisma.sysUser.create({
        data: {
          userId: BigInt(1),
          username: `itest_a_me_${ts}`,
          nickname: "MockJwtUser",
          password: hash,
          status: 1,
        },
      });
    }
    // 显式主键不会推进序列，后续自动创建用户会与 userId=1 冲突。
    // 只允许把序列往前推，绝不回退：回退会让后续测试文件复用已删除用户的 ID，
    // 撞上 Redis 里按 userId 缓存的权限 / 认证状态（表现为随机的 200 或 401）。
    await prisma.$queryRawUnsafe(`
      WITH seq AS (
        SELECT pg_get_serial_sequence('sys_user', 'user_id')::regclass AS name
      )
      SELECT setval(
        name,
        GREATEST(
          (SELECT COALESCE(MAX(user_id), 1) FROM sys_user),
          COALESCE(pg_sequence_last_value(name), 1)
        )
      )
      FROM seq
    `);
  });

  afterAll(async () => {
    await prisma.sysUser.updateMany({
      where: { username: { startsWith: "itest_a_" } },
      data: { deletedAt: new Date() },
    });
    // 还原 userId=1 的原始状态，避免把「已软删」的用户永久复活给其他文件
    if (createdMockUser) {
      await prisma.$executeRaw`DELETE FROM sys_user WHERE user_id = 1`;
    } else if (originalUserState) {
      await prisma.$executeRaw`
        UPDATE sys_user
        SET deleted_at = ${originalUserState.deleted_at}, status = ${originalUserState.status}
        WHERE user_id = 1`;
    }
    // 清理锁计数器
    const client = redis.getClient();
    const keys = await client.keys("auth:fail:*");
    if (keys.length > 0) await client.del(...keys);
    const lockKeys = await client.keys("auth:lockout:*");
    if (lockKeys.length > 0) await client.del(...lockKeys);
    await app?.close();
  });

  async function cu(suffix = "") {
    return prisma.sysUser.create({
      data: {
        username: `itest_a_${ts}${suffix}`,
        nickname: "T",
        password: hash,
        status: 1,
      },
    });
  }

  function cookies(res: request.Response): string[] {
    const raw = res.headers["set-cookie"];
    if (!raw) return [];
    return Array.isArray(raw) ? (raw as string[]) : [raw as string];
  }

  // ===================================================================
  // Login
  // ===================================================================

  describe("POST /auth/login", () => {
    it("登录成功返回 data.accessToken", async () => {
      const u = await cu("_ok");
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      expect(r.status).toBe(200);
      expect(r.body.code).toBe(0);
      expect(typeof r.body.data?.accessToken).toBe("string");
      expect(r.body.data.accessToken.length).toBeGreaterThan(0);
    });

    it("错误密码返回 401", async () => {
      const u = await cu("_wp");
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: "wrong!!!" });
      expect(r.status).toBe(401);
    });

    it("不存在用户返回 401", async () => {
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: `nobody_${ts}`, password: "ValidPass123" });
      expect(r.status).toBe(401);
    });

    it("空字段返回 400", async () => {
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: "", password: "" });
      expect(r.status).toBe(400);
    });

    it("密码以哈希形式存储（非明文）", async () => {
      const u = await cu("_hash");
      const dbUser = await prisma.sysUser.findUnique({
        where: { userId: u.userId },
      });
      expect(dbUser!.password).not.toBe(TEST_PW);
      // 测试夹具直接写入旧 bcrypt 哈希，用于覆盖兼容分支
      expect(dbUser!.password).toMatch(/^\$2[aby]\$/);
    });

    it("旧 bcrypt 哈希登录成功后升级为 Argon2id", async () => {
      const u = await cu("_rehash");
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      expect(r.status).toBe(200);

      const dbUser = await prisma.sysUser.findUnique({
        where: { userId: u.userId },
      });
      expect(dbUser!.password).toMatch(/^\$argon2id\$/);
    });

    it("登录成功返回 refreshToken Cookie", async () => {
      const u = await cu("_ck");
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      const c = cookies(r);
      expect(c.some((x) => x.startsWith("refresh_token="))).toBe(true);
    });

    it("登录成功返回 CSRF Cookie", async () => {
      const u = await cu("_csrf");
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      const c = cookies(r);
      expect(c.some((x) => x.startsWith("csrf_token="))).toBe(true);
    });

    it("登录成功应记录浏览器与操作系统", async () => {
      const u = await cu("_ua");
      const ua =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

      const res = await request(app.getHttpServer())
        .post("/auth/login")
        .set("User-Agent", ua)
        .send({ username: u.username, password: TEST_PW });
      expect(res.status).toBe(200);

      const log = await vi.waitFor(async () => {
        const row = await prisma.sysLoginInfo.findFirst({
          where: { username: u.username },
          orderBy: { infoId: "desc" },
        });
        if (!row) throw new Error("登录日志尚未写入");
        return row;
      });
      expect(log.browser).toContain("Chrome");
      expect(log.operationSystem).toContain("Windows");
      expect(log.loginLocation).toBe("本机");
    });

    it("账号锁定：连续失败 MAX_ATTEMPTS 次后锁定", async () => {
      const u = await cu("_lock");
      // 故意输错密码
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        await request(app.getHttpServer())
          .post("/auth/login")
          .send({ username: u.username, password: "wrong-password" });
      }
      // 第 MAX_ATTEMPTS+1 次必须被锁定，即使密码正确
      const r = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      expect(r.status).toBe(401);
      expect(r.body.message).toContain("登录失败次数过多");
    }, 30000);
  });

  describe("强制修改密码", () => {
    it("未改密用户应被拦截，改密后恢复正常", async () => {
      // 默认 app 使用 MockJwtGuard，无法覆盖 JWT 中的 mustChangePassword；
      // 这里单独启动真实 JWT 守卫的应用验证完整链路。
      const realApp = await createIntegrationApp({
        modules: [ControllersModule],
        mockAuth: false,
      });

      try {
        const username = `itest_a_mcp_${ts}`;
        const user = await prisma.sysUser.create({
          data: {
            username,
            nickname: "强制改密",
            password: hash,
            status: 1,
            isAdmin: true,
            mustChangePassword: true,
          },
        });

        const login = await request(realApp.getHttpServer())
          .post("/auth/login")
          .send({ username, password: TEST_PW });
        expect(login.status).toBe(200);
        expect(login.body.data.mustChangePassword).toBe(true);
        const accessToken = login.body.data.accessToken as string;

        const blocked = await request(realApp.getHttpServer())
          .get("/sys-users")
          .set("Authorization", `Bearer ${accessToken}`)
          .query({ pageNum: 1, pageSize: 10 });
        expect(blocked.status).toBe(403);

        const change = await request(realApp.getHttpServer())
          .post("/auth/change-password")
          .set("Authorization", `Bearer ${accessToken}`)
          .send({ oldPassword: TEST_PW, newPassword: "NewStrong123" });
        expect(change.status).toBe(200);

        const relogin = await request(realApp.getHttpServer())
          .post("/auth/login")
          .send({ username, password: "NewStrong123" });
        expect(relogin.status).toBe(200);
        expect(relogin.body.data.mustChangePassword).toBe(false);

        const allowed = await request(realApp.getHttpServer())
          .get("/sys-users")
          .set("Authorization", `Bearer ${relogin.body.data.accessToken}`)
          .query({ pageNum: 1, pageSize: 10 });
        expect(allowed.status).toBe(200);

        await prisma.sysUser.update({
          where: { userId: user.userId },
          data: { mustChangePassword: false },
        });
      } finally {
        await realApp.close();
      }
    });
  });

  // ===================================================================
  // Refresh
  // ===================================================================

  describe("POST /auth/refresh", () => {
    it("有效 Cookie 刷新成功", async () => {
      const u = await cu("_rf");
      const lr = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      const c = cookies(lr);
      const rf = c.find((x) => x.startsWith("refresh_token="));
      const cs = c.find((x) => x.startsWith("csrf_token="));
      expect(rf).toBeDefined();
      expect(cs).toBeDefined();
      // set-cookie 含 Path/HttpOnly 等属性，Cookie 请求头只能携带 name=value
      const cookieHeader = [rf!, cs!]
        .map((cookie) => cookie.split(";")[0])
        .join("; ");
      const csrfToken =
        cs!.split(";")[0]?.replace("csrf_token=", "") ?? "";
      const r = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set("Cookie", cookieHeader)
        .set("X-CSRF-Token", csrfToken);
      expect(r.status).toBe(200);
      expect(r.body.data.accessToken).toBeDefined();
    });

    it("无 Cookie 刷新返回 401", async () => {
      const r = await request(app.getHttpServer()).post("/auth/refresh");
      expect(r.status).toBe(401);
    });

    it("无效 refresh_token 返回 401 而不是 500", async () => {
      const r = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set("Cookie", "refresh_token=invalid_token; csrf_token=abc")
        .set("X-CSRF-Token", "abc");
      expect(r.status).toBe(401);
    });
  });

  // ===================================================================
  // Logout
  // ===================================================================

  describe("POST /auth/logout", () => {
    it("登出后 refresh 应失败（token 已加入黑名单）", async () => {
      const u = await cu("_lo");
      const lr = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: u.username, password: TEST_PW });
      expect(lr.status).toBe(200);
      expect(lr.body.code).toBe(0);
      const ck = cookies(lr);
      expect(ck.length).toBeGreaterThan(0);
      const tk = lr.body.data.accessToken as string;
      expect(typeof tk).toBe("string");
      // Set-Cookie 含 Path/HttpOnly 等属性，Cookie 请求头只能携带 name=value
      const cookieHeader = ck.map((cookie) => cookie.split(";")[0]).join("; ");
      const csrfToken =
        ck
          .find((cookie) => cookie.startsWith("csrf_token="))!
          .split(";")[0]
          ?.replace("csrf_token=", "") ?? "";

      const lo = await request(app.getHttpServer())
        .post("/auth/logout")
        .set("Cookie", cookieHeader)
        .set("X-CSRF-Token", csrfToken)
        .set("Authorization", `Bearer ${tk}`);
      expect(lo.status).toBe(200);

      const rr = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set("Cookie", cookieHeader)
        .set("X-CSRF-Token", csrfToken);
      expect(rr.status).toBe(401);
    });
  });

  // ===================================================================
  // GET /auth/me
  // ===================================================================

  describe("GET /auth/me", () => {
    it("获取当前用户信息成功（MockJwtGuard 固定 userId=1）", async () => {
      const r = await request(app.getHttpServer()).get("/auth/me");
      expect(r.status).toBe(200);
      expect(r.body.data.id).toBe("1");
    });

    it("无 Token 仍可通过 MockJwtGuard", async () => {
      const r = await request(app.getHttpServer()).get("/auth/me");
      expect(r.status).toBe(200);
    });
  });
});

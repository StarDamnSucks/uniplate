/**
 * @file 认证流程集成测试 (Testcontainers + Full NestJS App)
 *
 * 测试完整的认证生命周期：登录 → 访问受保护资源 → 刷新令牌 → 登出
 * 使用真实数据库和 Redis，验证端到端的认证链路。
 *
 * 注意：MockJwtGuard 会旁路 JWT 验证，受保护资源的访问测试
 * 主要验证请求链路通畅，而非 Token 有效性。
 */

import { INestApplication } from "@nestjs/common";
import { describe, beforeAll, afterAll, it, expect } from "vitest";
import request from "supertest";
import * as bcrypt from "bcryptjs";
import { PrismaService } from "@uniplate/server-core";
import { RedisService } from "@uniplate/server-core";
import { ControllersModule } from "@/controllers.module";
import {
  createIntegrationApp,
  getTestServices,
} from "./helpers/integration-app";

const TEST_PW = "FlowTest123456";

describe("认证流程集成测试", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let accessToken: string;
  let refreshTokenCookie: string;
  let csrfTokenCookie: string;
  let csrfToken: string;
  let previousRefreshTokenCookie = "";
  let previousCsrfTokenCookie = "";
  let previousCsrfToken = "";
  const ts = Date.now();

  beforeAll(async () => {
    // 本文件验证真实 JWT 认证链路（无 Token 401、登出黑名单），
    // 必须保留真实 JwtAuthGuard，不能使用 MockJwtGuard。
    app = await createIntegrationApp({
      modules: [ControllersModule],
      mockAuth: false,
    });
    ({ prisma, redis } = getTestServices(app));
  });

  afterAll(async () => {
    await prisma.sysUser.updateMany({
      where: { username: { startsWith: "itest_flow_" } },
      data: { deletedAt: new Date() },
    });
    const client = redis.getClient();
    const keys = await client.keys("auth:fail:*");
    if (keys.length > 0) await client.del(...keys);
    const lockKeys = await client.keys("auth:lockout:*");
    if (lockKeys.length > 0) await client.del(...lockKeys);
    await app?.close();
  });

  async function createTestUser(suffix: string) {
    const hash = await bcrypt.hash(TEST_PW, 10);
    return prisma.sysUser.create({
      data: {
        username: `itest_flow_${ts}${suffix}`,
        nickname: "流程测试",
        password: hash,
        status: 1,
      },
    });
  }

  function extractCookies(res: request.Response) {
    const raw = res.headers["set-cookie"];
    if (!raw) return { refresh: "", csrf: "", csrfValue: "" };
    const cookies = Array.isArray(raw) ? (raw as string[]) : [raw as string];
    const refresh = cookies.find((x) => x.startsWith("refresh_token=")) || "";
    const csrf = cookies.find((x) => x.startsWith("csrf_token=")) || "";
    const csrfValue = csrf.replace("csrf_token=", "").split(";")[0] ?? "";
    return { refresh, csrf, csrfValue };
  }

  // ===================================================================
  // Step 1: 登录
  // ===================================================================

  describe("登录", () => {
    it("应使用正确凭据登录成功", async () => {
      const user = await createTestUser("_login");
      const res = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: user.username, password: TEST_PW });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.accessToken).toBeDefined();

      accessToken = res.body.data.accessToken;

      const cookies = extractCookies(res);
      refreshTokenCookie = cookies.refresh;
      csrfTokenCookie = cookies.csrf;
      csrfToken = cookies.csrfValue;

      expect(refreshTokenCookie).toBeTruthy();
      expect(csrfTokenCookie).toBeTruthy();
    });

    it("应拒绝错误密码", async () => {
      const user = await createTestUser("_wrong");
      const res = await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: user.username, password: "wrongpassword" });

      expect(res.status).toBe(401);
    });
  });

  // ===================================================================
  // Step 2: 访问受保护资源
  // ===================================================================

  describe("访问受保护资源", () => {
    it("应使用有效 Token 访问用户列表", async () => {
      const res = await request(app.getHttpServer())
        .get("/sys-users")
        .set("Authorization", `Bearer ${accessToken}`)
        .query({ pageNum: 1, pageSize: 10 });

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data).toHaveProperty("rows");
      expect(res.body.data).toHaveProperty("total");
    });

    it("应拒绝无 Token 的请求", async () => {
      const res = await request(app.getHttpServer())
        .get("/sys-users")
        .query({ pageNum: 1, pageSize: 10 });

      expect(res.status).toBe(401);
    });
  });

  // ===================================================================
  // Step 3: Token 刷新
  // ===================================================================

  describe("Token 刷新", () => {
    it("应成功刷新 Token", async () => {
      previousRefreshTokenCookie = refreshTokenCookie;
      previousCsrfTokenCookie = csrfTokenCookie;
      previousCsrfToken = csrfToken;

      const res = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set("Cookie", [refreshTokenCookie, csrfTokenCookie].join("; "))
        .set("X-CSRF-Token", csrfToken);

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.accessToken).toBeDefined();

      accessToken = res.body.data.accessToken;

      const cookies = extractCookies(res);
      refreshTokenCookie = cookies.refresh;
      csrfTokenCookie = cookies.csrf;
      csrfToken = cookies.csrfValue;
    });

    it("旧 Refresh Token 重放应返回 401", async () => {
      const res = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set(
          "Cookie",
          [previousRefreshTokenCookie, previousCsrfTokenCookie].join("; "),
        )
        .set("X-CSRF-Token", previousCsrfToken);

      expect(res.status).toBe(401);
    });

    it("旧 Refresh Token 重放后新 Access Token 也应失效（会话已吊销）", async () => {
      const res = await request(app.getHttpServer())
        .get("/sys-users")
        .set("Authorization", `Bearer ${accessToken}`)
        .query({ pageNum: 1, pageSize: 10 });

      expect(res.status).toBe(401);
    });
  });

  // ===================================================================
  // Step 4: 登出
  // ===================================================================

  describe("登出", () => {
    it("应成功登出", async () => {
      const res = await request(app.getHttpServer())
        .post("/auth/logout")
        .set("Authorization", `Bearer ${accessToken}`)
        .set("Cookie", [refreshTokenCookie, csrfTokenCookie].join("; "));

      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
    });

    it("登出后刷新应失败（token 已加入黑名单）", async () => {
      const res = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set("Cookie", [refreshTokenCookie, csrfTokenCookie].join("; "))
        .set("X-CSRF-Token", csrfToken);

      expect(res.status).toBe(401);
    });

    it("无效 Refresh Token 应返回 401 而不是 500", async () => {
      const res = await request(app.getHttpServer())
        .post("/auth/refresh")
        .set("Cookie", "refresh_token=invalid-token; csrf_token=csrf-value")
        .set("X-CSRF-Token", "csrf-value");

      expect(res.status).toBe(401);
    });
  });
});

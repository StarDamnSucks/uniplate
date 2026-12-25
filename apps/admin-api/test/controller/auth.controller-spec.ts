/**
 * @file 认证模块控制器契约测试
 *
 * 测试认证相关接口：
 * - POST /auth/login  用户登录
 * - POST /auth/refresh 刷新令牌
 * - POST /auth/logout 用户登出
 */

import { INestApplication, ServiceUnavailableException } from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";
import request from "supertest";
import { AuthController } from "@/auth/auth.controller";
import {
  AuthService,
  type CurrentUserResponseDto,
  type LoginResponseDto,
} from "@uniplate/system-core";
import { AuthHttpService } from "@uniplate/system-core";
import { createTestApp } from "./helpers/create-test-app";
import { expectSwaggerShape } from "../helpers/swagger-contract";

/** 模拟认证服务 */
const mockAuthService = {
  login: vi.fn(),
  refresh: vi.fn(),
  logoutByRefreshToken: vi.fn(),
  exportAccountData: vi.fn(),
  deleteAccount: vi.fn(),
  getCurrentUser: vi.fn(),
};

/** 登录/刷新的服务返回值（refreshToken 只写 Cookie，不进响应体） */
const mockLoginResult = {
  accessToken: "test-token",
  refreshToken: "test-refresh-token",
  csrfToken: "test-csrf-token",
  mustChangePassword: false,
} satisfies LoginResponseDto & { refreshToken: string };

/** 当前用户响应 */
const mockCurrentUser = {
  id: "1",
  username: "admin",
  nickname: "管理员",
  isAdmin: true,
  email: "admin@example.com",
  avatar: "",
  roles: ["admin"],
  roleNames: ["管理员"],
  permissions: ["*:*:*"],
  mustChangePassword: false,
} satisfies CurrentUserResponseDto;

describe("认证模块 (controller)", () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: mockAuthService },
        AuthHttpService,
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("POST /auth/login", () => {
    it("登录成功应返回 accessToken", () => {
      mockAuthService.login.mockResolvedValue(mockLoginResult);

      return request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: "admin", password: "123456" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.accessToken).toBe("test-token");
          expectSwaggerShape("LoginResponseDto", res.body.data);
        });
    });

    it("缺少用户名应返回 400", () => {
      return request(app.getHttpServer())
        .post("/auth/login")
        .send({ password: "123456" })
        .expect(400);
    });

    it("缺少密码应返回 400", () => {
      return request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: "admin" })
        .expect(400);
    });

    it("非受信 Origin 的登录请求应返回 403（登录 CSRF 防护）", async () => {
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Origin", "https://evil.example")
        .send({ username: "admin", password: "123456" })
        .expect(403);

      expect(mockAuthService.login).not.toHaveBeenCalled();
    });

    it("受信 Origin 的登录请求应放行", async () => {
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");
      mockAuthService.login.mockResolvedValue(mockLoginResult);

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Origin", "http://localhost:8081")
        .send({ username: "admin", password: "123456" })
        .expect(200);
    });

    it("同源但 scheme 与白名单不一致时应返回 403", async () => {
      // Origin 的 host 与 Host 相同，但白名单是 https：
      // 不能因为 host 相同就放行 http 页面（登录 CSRF 边缘面）。
      vi.stubEnv("CORS_ORIGIN", "https://admin.example.com");

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Host", "admin.example.com")
        .set("Origin", "http://admin.example.com")
        .send({ username: "admin", password: "123456" })
        .expect(403);

      expect(mockAuthService.login).not.toHaveBeenCalled();
    });

    it("未配置 CORS_ORIGIN 时应回退到默认来源而不是静默放行", async () => {
      // 回归：曾直接读 process.env（env.ts 的默认值不回写 process.env），
      // 未显式设置时 allowed 为空 → 来源校验被跳过，任意 Origin 都能登录。
      vi.stubEnv("CORS_ORIGIN", "");
      mockAuthService.login.mockResolvedValue(mockLoginResult);

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Origin", "http://localhost:8081")
        .send({ username: "admin", password: "123456" })
        .expect(200);

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Origin", "https://evil.example")
        .send({ username: "admin", password: "123456" })
        .expect(403);
    });

    it("同源但不能证明属于受信来源时应拒绝（防 DNS rebinding）", async () => {
      // 攻击者域名解析到本机 IP 时，Host 与 Origin 都是 evil.example。
      // 只比较 Host 会放行，因此同源还必须命中 CORS_ORIGIN 或回环地址。
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Host", "admin.internal")
        .set("Origin", "https://admin.internal")
        .send({ username: "admin", password: "123456" })
        .expect(403);
    });

    it("同源回环地址应放行（Swagger Try it out / 本地 docker run）", async () => {
      // 反代未透传 X-Forwarded-Proto 时 req.secure 为 false，
      // 按 scheme 比较会把合法的 http 同源请求误判为跨站。
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");
      mockAuthService.login.mockResolvedValue(mockLoginResult);

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Host", "localhost:8080")
        .set("Origin", "http://localhost:8080")
        .send({ username: "admin", password: "123456" })
        .expect(200);
    });

    it("Origin 为 null 字面量时应视为不可信", async () => {
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");

      await request(app.getHttpServer())
        .post("/auth/login")
        .set("Origin", "null")
        .send({ username: "admin", password: "123456" })
        .expect(403);
    });

    it("短于 6 位的历史口令应交给认证服务而不是被 400 拦截", async () => {
      // bcrypt 哈希无法反查历史口令长度，登录若套用密码策略会锁死老账号；
      // 是否匹配由认证服务判断，DTO 只负责非空与长度上限。
      mockAuthService.login.mockResolvedValue(mockLoginResult);

      await request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: "admin", password: "123" })
        .expect(200);

      expect(mockAuthService.login).toHaveBeenCalledWith(
        "admin",
        "123",
        expect.any(String),
        expect.any(String),
      );
    });

    it("空密码应返回 400", () => {
      return request(app.getHttpServer())
        .post("/auth/login")
        .send({ username: "admin", password: "" })
        .expect(400);
    });
  });

  describe("POST /auth/refresh", () => {
    it("刷新成功应返回新的 accessToken", () => {
      mockAuthService.refresh.mockResolvedValue({
        ...mockLoginResult,
        accessToken: "new-token",
      });

      return request(app.getHttpServer())
        .post("/auth/refresh")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.accessToken).toBe("new-token");
          expectSwaggerShape("LoginResponseDto", res.body.data);
        });
    });
  });

  describe("GET /auth/me", () => {
    it("获取当前用户信息应符合 CurrentUserResponseDto 契约", () => {
      mockAuthService.getCurrentUser.mockResolvedValue(mockCurrentUser);

      return request(app.getHttpServer())
        .get("/auth/me")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expectSwaggerShape("CurrentUserResponseDto", res.body.data);
        });
    });
  });

  describe("POST /auth/logout", () => {
    it("登出成功应返回 success: true", () => {
      mockAuthService.logoutByRefreshToken.mockResolvedValue({ success: true });

      return request(app.getHttpServer())
        .post("/auth/logout")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.success).toBe(true);
      });
    });

    it("非受信 Origin 的登出请求应返回 403（阻止跨站强制登出）", async () => {
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");
      mockAuthService.logoutByRefreshToken.mockResolvedValue({ success: true });

      await request(app.getHttpServer())
        .post("/auth/logout")
        .set("Origin", "https://evil.example")
        .expect(403)
        .expect((res) => {
          expect(res.headers["set-cookie"]).toBeUndefined();
        });

      expect(mockAuthService.logoutByRefreshToken).not.toHaveBeenCalled();
    });

    it("受信 Origin 的登出请求应放行", async () => {
      vi.stubEnv("CORS_ORIGIN", "http://localhost:8081");
      mockAuthService.logoutByRefreshToken.mockResolvedValue({ success: true });

      await request(app.getHttpServer())
        .post("/auth/logout")
        .set("Origin", "http://localhost:8081")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.success).toBe(true);
        });

      expect(mockAuthService.logoutByRefreshToken).toHaveBeenCalled();
    });

    it("服务端撤销会话失败时应返回 503 且仍清除 Cookie", async () => {
      mockAuthService.logoutByRefreshToken.mockRejectedValue(
        new ServiceUnavailableException({
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          message: "登出失败，请稍后重试",
        }),
      );

      await request(app.getHttpServer())
        .post("/auth/logout")
        .expect(503)
        .expect((res) => {
          expect(res.body.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
          expect(res.headers["set-cookie"]).toBeDefined();
        });
    });
  });

  describe("GET /auth/export-data", () => {
    it("应返回当前用户的导出数据", () => {
      mockAuthService.exportAccountData.mockResolvedValue({
        formatVersion: 1,
        account: { id: "1", username: "admin" },
        roles: [],
        loginHistory: [],
        operationHistory: [],
        notice: "说明",
      });

      return request(app.getHttpServer())
        .get("/auth/export-data")
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.account.id).toBe("1");
          expect(mockAuthService.exportAccountData).toHaveBeenCalledWith("1");
        });
    });
  });

  describe("POST /auth/delete-account", () => {
    it("注销成功应返回 success 并清除认证 Cookie", () => {
      mockAuthService.deleteAccount.mockResolvedValue({ success: true });

      return request(app.getHttpServer())
        .post("/auth/delete-account")
        .send({ password: "Passw0rd!" })
        .expect(200)
        .expect((res) => {
          expect(res.body.code).toBe(0);
          expect(res.body.data.success).toBe(true);
          expect(mockAuthService.deleteAccount).toHaveBeenCalledWith(
            "1",
            "Passw0rd!",
            undefined,
          );
          const cookies = res.headers["set-cookie"];
          const cookieText = Array.isArray(cookies)
            ? cookies.join(";")
            : (cookies ?? "");
          expect(cookieText).toContain("refresh_token=");
        });
    });

    it("缺少密码应返回 400", async () => {
      await request(app.getHttpServer())
        .post("/auth/delete-account")
        .send({})
        .expect(400);

      expect(mockAuthService.deleteAccount).not.toHaveBeenCalled();
    });
  });
});

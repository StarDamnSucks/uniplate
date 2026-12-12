/**
 * @file 认证接口限流门禁
 *
 * 回归（P3）：所有 Playwright/集成配置都设 `THROTTLE_ENABLED=false`，
 * 登录 5/min、刷新 30/min 从未被真实断言过。这里用内存限流存储
 * 单独验证两条阈值，不依赖 Redis 与 Docker。
 */
import { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import request from "supertest";
import { AuthService, AuthHttpService } from "@uniplate/system-core";
import { AuthController } from "@/auth/auth.controller";
import { DevSkipThrottlerGuard } from "@uniplate/server-core";

const mockAuthService = {
  login: vi.fn(),
  refresh: vi.fn(),
  logoutByRefreshToken: vi.fn(),
  changePassword: vi.fn(),
  unlockAccount: vi.fn(),
  getCurrentUser: vi.fn(),
};

describe("认证接口限流", () => {
  let app: INestApplication;

  beforeAll(async () => {
    vi.stubEnv("THROTTLE_ENABLED", "true");
    vi.stubEnv("NODE_ENV", "test");

    const moduleFixture = await Test.createTestingModule({
      imports: [
        // 用默认内存存储：不依赖 Redis，验证的是 @Throttle 声明与守卫链路
        ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 100 }] }),
      ],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: mockAuthService },
        AuthHttpService,
        { provide: APP_GUARD, useClass: DevSkipThrottlerGuard },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    mockAuthService.login.mockResolvedValue({
      accessToken: "test-token",
      refreshToken: "test-refresh",
      csrfToken: "test-csrf",
    });
  });

  it("登录超过 5 次/分钟应返回 429", async () => {
    const server = app.getHttpServer();
    const payload = { username: "admin", password: "password123" };

    for (let i = 0; i < 5; i += 1) {
      await request(server).post("/auth/login").send(payload).expect(201);
    }
    await request(server).post("/auth/login").send(payload).expect(429);

    // 429 应发生在调用业务服务之前
    expect(mockAuthService.login).toHaveBeenCalledTimes(5);
  });

  it("刷新超过 30 次/分钟应返回 429", async () => {
    mockAuthService.refresh.mockResolvedValue({
      accessToken: "new-token",
      refreshToken: "new-refresh",
      csrfToken: "new-csrf",
      mustChangePassword: false,
    });
    const server = app.getHttpServer();

    for (let i = 0; i < 30; i += 1) {
      await request(server).post("/auth/refresh").expect(200);
    }
    await request(server).post("/auth/refresh").expect(429);
    expect(mockAuthService.refresh).toHaveBeenCalledTimes(30);
  });
});

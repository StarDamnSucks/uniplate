/**
 * @file 健康检查接口测试
 *
 * 覆盖 GET /health/live、GET /health/ready 与兼容别名 GET /health：
 * - live 只反映进程存活，依赖不可用时仍返回 200，且不访问 DB/Redis
 * - ready 检查 DB/Redis，任一不可用时返回 503；匿名响应只给通用文案，
 *   故障组件只写入服务端日志
 * - /health 与 /health/ready 行为一致（向后兼容）
 * - 优雅关闭开始后 ready 立即 503，live 仍返回 200
 */

import { INestApplication, Logger } from "@nestjs/common";
import request from "supertest";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { HealthController } from "@/health.controller";
import { HealthService } from "@/health.service";
import { createTestApp } from "./helpers/create-test-app";

describe("健康检查 (controller)", () => {
  let app: INestApplication;

  /** 创建测试应用，返回可断言的依赖 mock */
  async function createApp(
    options: {
      queryRaw?: () => Promise<unknown>;
      ping?: () => Promise<unknown>;
    } = {},
  ) {
    const queryRaw = vi.fn(
      options.queryRaw ?? (() => Promise.resolve([{ "?column?": 1 }])),
    );
    const ping = vi.fn(options.ping ?? (() => Promise.resolve("PONG")));

    app = await createTestApp({
      controllers: [HealthController],
      providers: [
        HealthService,
        { provide: PrismaService, useValue: { $queryRaw: queryRaw } },
        {
          provide: RedisService,
          useValue: { getClient: () => ({ ping }) },
        },
      ],
    });

    return { queryRaw, ping };
  }

  afterEach(async () => {
    if (app) await app.close();
    vi.restoreAllMocks();
  });

  it("GET /health/live 在依赖不可用时仍返回 200 且不访问依赖", async () => {
    const { queryRaw, ping } = await createApp({
      queryRaw: () => Promise.reject(new Error("db down")),
      ping: () => Promise.reject(new Error("redis down")),
    });

    await request(app.getHttpServer())
      .get("/health/live")
      .expect(200)
      .expect((res) => {
        expect(res.body.code).toBe(0);
        expect(res.body.data).toEqual({ status: "ok" });
      });

    expect(queryRaw).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
  });

  it("GET /health/ready 依赖全部可用时返回 200", async () => {
    await createApp();

    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(200)
      .expect((res) => {
        expect(res.body.code).toBe(0);
        expect(res.body.data).toEqual({
          status: "ok",
          database: "connected",
          redis: "connected",
        });
      });
  });

  it("GET /health/ready 数据库不可用时返回 503", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    await createApp({
      queryRaw: () => Promise.reject(new Error("db down")),
    });

    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(503)
      .expect((res) => {
        // HTTP 状态保持传输语义，code 取自注册表：503 → ERROR_CODES.SERVICE_UNAVAILABLE
        expect(res.body.code).toBe(10010);
        // 匿名响应不暴露内部组件
        expect(res.body.message).toBe("服务暂时不可用，请稍后重试");
        expect(res.body.message).not.toContain("database");
      });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("database"));
  });

  it("GET /health/ready Redis 不可用时返回 503", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    await createApp({
      ping: () => Promise.reject(new Error("redis down")),
    });

    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(503)
      .expect((res) => {
        expect(res.body.code).toBe(10010);
        expect(res.body.message).toBe("服务暂时不可用，请稍后重试");
        expect(res.body.message).not.toContain("redis");
      });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("redis"));
  });

  it("GET /health 作为 ready 的兼容别名返回 200", async () => {
    await createApp();

    await request(app.getHttpServer())
      .get("/health")
      .expect(200)
      .expect((res) => {
        expect(res.body.data).toEqual({
          status: "ok",
          database: "connected",
          redis: "connected",
        });
      });
  });

  it("GET /health 作为 ready 的兼容别名在依赖不可用时返回 503", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    await createApp({
      ping: () => Promise.reject(new Error("redis down")),
    });

    await request(app.getHttpServer()).get("/health").expect(503);
  });

  it("优雅关闭开始后 ready 与 /health 立即返回 503，live 仍返回 200", async () => {
    const { queryRaw, ping } = await createApp();
    const health = app.get(HealthService);

    // 先产生一次成功缓存，确认关闭状态优先于缓存
    await health.checkReadiness();
    queryRaw.mockClear();
    ping.mockClear();

    health.beforeApplicationShutdown("SIGTERM");

    await request(app.getHttpServer())
      .get("/health/ready")
      .expect(503)
      .expect((res) => {
        expect(res.body.code).toBe(10010);
        expect(res.body.message).toBe("服务暂时不可用，请稍后重试");
      });
    await request(app.getHttpServer()).get("/health").expect(503);
    await request(app.getHttpServer())
      .get("/health/live")
      .expect(200)
      .expect((res) => {
        expect(res.body.data).toEqual({ status: "ok" });
      });

    expect(queryRaw).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
  });
});

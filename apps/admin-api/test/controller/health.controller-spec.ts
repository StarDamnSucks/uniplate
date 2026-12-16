/**
 * @file 健康检查接口测试
 *
 * 覆盖 GET /health 的正常与降级场景：
 * - 数据库与 Redis 均可用时返回 200
 * - 任一依赖不可用时返回 503，匿名响应只给通用文案，
 *   故障组件只写入服务端日志
 */

import { INestApplication, Logger } from "@nestjs/common";
import request from "supertest";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { HealthController } from "@/health.controller";
import { createTestApp } from "./helpers/create-test-app";

/** 构造 Prisma 健康检查 mock */
function createPrismaMock(queryRaw: () => Promise<unknown>) {
  return { $queryRaw: queryRaw };
}

/** 构造 Redis 健康检查 mock */
function createRedisMock(ping: () => Promise<unknown>) {
  return { getClient: () => ({ ping }) };
}

describe("健康检查 (controller)", () => {
  let app: INestApplication;

  async function createApp(options: {
    queryRaw?: () => Promise<unknown>;
    ping?: () => Promise<unknown>;
  }) {
    app = await createTestApp({
      controllers: [HealthController],
      providers: [
        {
          provide: PrismaService,
          useValue: createPrismaMock(
            options.queryRaw ?? (() => Promise.resolve([{ "?column?": 1 }])),
          ),
        },
        {
          provide: RedisService,
          useValue: createRedisMock(options.ping ?? (() => Promise.resolve("PONG"))),
        },
      ],
    });
  }

  afterEach(async () => {
    if (app) await app.close();
  });

  it("依赖全部可用时返回 200", async () => {
    await createApp({});

    await request(app.getHttpServer())
      .get("/health")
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

  it("数据库不可用时返回 503", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    await createApp({
      queryRaw: () => Promise.reject(new Error("db down")),
    });

    await request(app.getHttpServer())
      .get("/health")
      .expect(503)
      .expect((res) => {
        // HTTP 状态保持传输语义，code 取自注册表：503 → ERROR_CODES.SERVICE_UNAVAILABLE
        expect(res.body.code).toBe(10010);
        // 匿名响应不暴露内部组件
        expect(res.body.message).toBe("服务暂时不可用，请稍后重试");
        expect(res.body.message).not.toContain("database");
      });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("database"));
    warn.mockRestore();
  });

  it("Redis 不可用时返回 503", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    await createApp({
      ping: () => Promise.reject(new Error("redis down")),
    });

    await request(app.getHttpServer())
      .get("/health")
      .expect(503)
      .expect((res) => {
        expect(res.body.code).toBe(10010);
        expect(res.body.message).toBe("服务暂时不可用，请稍后重试");
        expect(res.body.message).not.toContain("redis");
      });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("redis"));
    warn.mockRestore();
  });
});

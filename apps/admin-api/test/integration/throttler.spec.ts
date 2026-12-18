/**
 * @file 限流存储集成测试
 *
 * 回归保护：ThrottlerModule 的工厂早于 onModuleInit 执行，
 * RedisService.getClient() 必须惰性创建客户端，否则
 * @nest-lab/throttler-storage-redis 会新建一个默认 localhost 连接。
 *
 * 验证两点：
 * 1. 限流存储的 redis 实例与 RedisService 完全一致（对象身份）
 * 2. 超过阈值时返回 429，证明限流真实生效
 */

import { Controller, Get, INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import {
  getStorageToken,
  Throttle,
  ThrottlerGuard,
  ThrottlerModule,
} from "@nestjs/throttler";
import { ThrottlerStorageRedisService } from "@nest-lab/throttler-storage-redis";
import request from "supertest";
import { RedisService, ServerCoreModule } from "@uniplate/server-core";

/** 测试用限流接口：每个窗口仅允许 2 次 */
@Controller("throttle-test")
class ThrottleTestController {
  @Get()
  @Throttle({ default: { limit: 2, ttl: 60_000 } })
  ping() {
    return { ok: true };
  }
}

describe("限流 Redis 存储集成", () => {
  let app: INestApplication;
  let redis: RedisService;

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [
        ServerCoreModule,
        ThrottlerModule.forRootAsync({
          imports: [ServerCoreModule],
          inject: [RedisService],
          useFactory: (redisService: RedisService) => ({
            throttlers: [{ ttl: 60_000, limit: 100 }],
            storage: new ThrottlerStorageRedisService(
              redisService.getClient(),
            ),
          }),
        }),
      ],
      controllers: [ThrottleTestController],
      providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    redis = app.get(RedisService);
  });

  afterAll(async () => {
    await app?.close();
  });

  it("限流存储必须复用 RedisService 的客户端", () => {
    const storage = app.get(getStorageToken()) as unknown as {
      redis: unknown;
    };

    expect(storage.redis).toBe(redis.getClient());
  });

  it("超过阈值应返回 429", async () => {
    const server = app.getHttpServer();

    await request(server).get("/throttle-test").expect(200);
    await request(server).get("/throttle-test").expect(200);
    await request(server).get("/throttle-test").expect(429);
  });
});

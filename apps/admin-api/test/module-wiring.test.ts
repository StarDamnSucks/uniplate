import { Test } from "@nestjs/testing";
import { ApplicationConfig } from "@nestjs/core";
import { describe, expect, it, vi } from "vitest";

import {
  DevSkipThrottlerGuard,
  ERROR_REPORTER,
  IdempotencyInterceptor,
  IpAllowlistGuard,
  NOOP_ERROR_REPORTER,
  OPERATION_LOG_WRITER,
  OperationLogInterceptor,
  PrismaService,
  RedisService,
  RequestContextInterceptor,
  ResponseTransformInterceptor,
} from "@uniplate/server-core";
import {
  JwtAuthGuard,
  MustChangePasswordGuard,
  PermissionsGuard,
  PrismaOperationLogWriter,
} from "@uniplate/system-core";
import { AppModule } from "@/app.module";
import { HealthService } from "@/health.service";
import { MockJwtGuard } from "./helpers/mock-jwt-guard";
import {
  AllowAllPermissionsGuard,
  buildIntegrationGuardProviders,
} from "./integration/helpers/integration-app";

/** 满足 ThrottlerStorageRedisService 构造与 CacheHelper 注入的最小 fake client */
function createRedisClient() {
  return {
    on: vi.fn(),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue("OK"),
    del: vi.fn().mockResolvedValue(1),
    incr: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    eval: vi.fn().mockResolvedValue(1),
    defineCommand: vi.fn(),
    scanStream: vi.fn(() => (async function* () {})()),
  };
}

describe("AppModule 装配", () => {
  it("编译后全局守卫顺序固定（含 MetricsMiddleware 初始化）", async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(PrismaService)
      .useValue({
        $connect: vi.fn(),
        $disconnect: vi.fn(),
        $queryRaw: vi.fn(),
        $queryRawUnsafe: vi.fn(),
        sysUser: {},
        sysRole: {},
        sysMenu: {},
        sysDept: {},
        sysOperationLog: {},
      })
      .overrideProvider(RedisService)
      .useValue({
        getClient: () => createRedisClient(),
        get: vi.fn(),
        set: vi.fn(),
        del: vi.fn(),
        incr: vi.fn(),
        execBatch: vi.fn(),
        scanStream: vi.fn(),
      })
      .compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    try {
      expect(moduleRef.get(OPERATION_LOG_WRITER)).toBeInstanceOf(
        PrismaOperationLogWriter,
      );
      // 测试环境即使遗留 SENTRY_DSN 也不会启用错误上报
      expect(moduleRef.get(ERROR_REPORTER)).toBe(NOOP_ERROR_REPORTER);
      const config = moduleRef.get(ApplicationConfig);
      // 入口层关闭编排需要取得与全局拦截器同一个实例，才能在断开连接前 drain
      const operationLogInterceptor = moduleRef.get(OperationLogInterceptor, {
        strict: false,
      });
      expect(
        config
          .getGlobalInterceptors()
          .map((interceptor) => interceptor.constructor),
      ).toEqual([
        RequestContextInterceptor,
        ResponseTransformInterceptor,
        IdempotencyInterceptor,
        OperationLogInterceptor,
      ]);
      expect(config.getGlobalInterceptors()).toContain(operationLogInterceptor);
      expect(moduleRef.get(HealthService, { strict: false })).toBeInstanceOf(
        HealthService,
      );
      expect(
        config.getGlobalGuards().map((guard) => guard.constructor),
      ).toEqual([
        DevSkipThrottlerGuard,
        IpAllowlistGuard,
        JwtAuthGuard,
        MustChangePasswordGuard,
        PermissionsGuard,
      ]);
    } finally {
      await app.close();
    }
  });

  it("集成构建器守卫顺序与生产一致", () => {
    expect(
      buildIntegrationGuardProviders().map((provider) => provider.useClass),
    ).toEqual([
      DevSkipThrottlerGuard,
      IpAllowlistGuard,
      MockJwtGuard,
      MustChangePasswordGuard,
      AllowAllPermissionsGuard,
    ]);
  });
});

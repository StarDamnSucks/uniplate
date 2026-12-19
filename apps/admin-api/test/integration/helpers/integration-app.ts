/**
 * @file 集成测试 NestJS App 构建器
 *
 * 使用 Testcontainers 管理的真实 PostgreSQL + Redis 实例，
 * 创建完整的 NestJS 应用（真实 PrismaService + RedisService + 所有 Service）。
 *
 * 与 createTestApp() 的区别：
 * - createTestApp()：Mock Service，仅测试 Controller 路由 + DTO 校验
 * - createIntegrationApp()：真实 Service + 真实 DB，测试完整业务逻辑链路
 *
 * 全局组件复用 server-core 的 CORE_GLOBAL_PROVIDERS：
 * - ValidationPipe（whitelist + forbidNonWhitelisted）
 * - ResponseTransformInterceptor（统一响应格式）
 * - RequestContextInterceptor（AsyncLocalStorage 上下文）
 * - AllExceptionsFilter（统一异常格式）
 *
 * 安全策略（测试环境）：
 * - 默认用 MockJwtGuard 注入测试用户（含 roleIds/deptId）
 * - mockAuth: false 时保留真实 JwtAuthGuard（auth-flow 等需要 401 的用例）
 * - 权限守卫统一放行（AllowAllPermissionsGuard）
 * - DevSkipThrottlerGuard 在 THROTTLE_ENABLED=false 时跳过；IpAllowlistGuard 在
 *   ADMIN_IP_ALLOWLIST 为空时不限制
 */

import { Test, TestingModule } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import { ThrottlerStorageRedisService } from "@nest-lab/throttler-storage-redis";
import { CanActivate, INestApplication } from "@nestjs/common";
import cookieParser from "cookie-parser";
import {
  CORE_GLOBAL_PROVIDERS,
  PrismaService,
  RedisService,
  ServerCoreModule,
} from "@uniplate/server-core";
import {
  JwtAuthGuard,
  PermissionsGuard,
  buildCoreGuardProviders,
} from "@uniplate/system-core";
import { MockJwtGuard } from "../../helpers/mock-jwt-guard";
import { openApiResponseContractMiddleware } from "../../helpers/openapi-response-contract";

/** 创建集成测试 App 的选项 */
export interface CreateIntegrationAppOptions {
  /** 要导入的模块列表（如 ControllersModule） */
  modules?: any[];
  /** 额外的 provider 覆盖（在模块提供者之上） */
  providers?: any[];
  /** 额外的模块导入 */
  extraImports?: any[];
  /** 是否使用 MockJwtGuard 覆盖真实 JWT 守卫（默认 true） */
  mockAuth?: boolean;
  /** 是否启用真实 PermissionsGuard（默认 false，统一放行） */
  realPermissions?: boolean;
}

/** 默认导入的基础设施聚合模块（Prisma/Redis 不再全局注册） */
const INFRA_MODULES = [ServerCoreModule];

/** 集成测试统一放行权限校验，认证仍由 JwtAuthGuard/MockJwtGuard 负责 */
export class AllowAllPermissionsGuard implements CanActivate {
  canActivate(): boolean {
    return true;
  }
}

/**
 * 构建集成测试的全局守卫 providers（可单测）
 *
 * 顺序与生产 CORE_GUARDS 一致，只替换 auth/permissions 实现。
 */
export function buildIntegrationGuardProviders(
  options: Pick<
    CreateIntegrationAppOptions,
    "mockAuth" | "realPermissions"
  > = {},
) {
  const authGuard = options.mockAuth === false ? JwtAuthGuard : MockJwtGuard;
  const permissionsGuard = options.realPermissions
    ? PermissionsGuard
    : AllowAllPermissionsGuard;
  return buildCoreGuardProviders({
    jwtAuthGuard: authGuard,
    permissionsGuard,
  });
}

/**
 * 创建完整的 NestJS 集成测试应用
 *
 * 导入真实的基础设施（Prisma + Redis）+ 指定的业务模块，
 * 覆盖认证/权限守卫，注册与生产环境一致的中间件栈。
 *
 * @param options - 构建选项
 * @returns 初始化后的 INestApplication（需在 afterAll 中 close）
 *
 * @example
 * ```typescript
 * const app = await createIntegrationApp({
 *   modules: [ControllersModule],
 * });
 * const prisma = app.get(PrismaService);
 * ```
 */
export async function createIntegrationApp(
  options: CreateIntegrationAppOptions = {},
): Promise<INestApplication> {
  const imports = [
    ...INFRA_MODULES,
    // DevSkipThrottlerGuard 需要 ThrottlerModule 提供 storage。存储与生产一致走
    // Redis（内存存储会让多实例/并发用例与真实行为脱节）；测试环境本身跳过限流。
    ThrottlerModule.forRootAsync({
      // forRootAsync 是独立动态模块，必须自己导入 ServerCoreModule 才能注入 RedisService
      imports: [ServerCoreModule],
      inject: [RedisService],
      useFactory: (redis: RedisService) => ({
        throttlers: [{ ttl: 60_000, limit: 100 }],
        storage: new ThrottlerStorageRedisService(redis.getClient()),
      }),
    }),
    ...(options.extraImports || []),
    ...(options.modules || []),
  ];

  const moduleBuilder = Test.createTestingModule({
    imports,
    providers: [
      ...CORE_GLOBAL_PROVIDERS,
      ...(options.providers || []),
      // 与生产一致的守卫顺序；只替换 auth/permissions 实现。
      ...buildIntegrationGuardProviders(options),
    ],
  });

  const moduleFixture: TestingModule = await moduleBuilder.compile();

  const app = moduleFixture.createNestApplication();

  // cookie-parser: AuthModule refresh/logout 需要读取 Cookie
  app.use(cookieParser());
  // 运行时 OpenAPI 响应契约（#326）：每个真实 HTTP 响应都按 api-swagger.json
  // 校验状态码与响应体；违规由 test/integration/helpers/openapi-contract-setup.ts
  // 的 afterEach 钩子统一断言。
  app.use(openApiResponseContractMiddleware);

  // 固定监听生命周期：避免 supertest 在每次请求时启停同一 HTTP server，
  // 导致 keep-alive 连接复用已关闭 socket（偶发 ECONNRESET/407）。
  await app.listen(0);
  return app;
}

/**
 * 获取集成测试 App 中的常用服务
 *
 * 便捷工具，避免在每个测试中重复 app.get()
 */
export function getTestServices(app: INestApplication) {
  return {
    prisma: app.get(PrismaService),
    redis: app.get(RedisService),
  };
}

/**
 * @file 应用根模块
 *
 * 聚合平台层模块与全部控制器。包含以下子模块：
 * - ServerCoreModule: 平台层（Prisma/Redis/认证，全局守卫依赖）
 * - ControllersModule: 聚合各领域 HTTP 控制器模块（按域导入业务模块）
 * - ThrottlerModule: 全局限流保护（Redis 存储）
 */

import { MiddlewareConsumer, Module, NestModule } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { ThrottlerStorageRedisService } from "@nest-lab/throttler-storage-redis";
import { LoggerModule } from "nestjs-pino";
import {
  CORE_GLOBAL_PROVIDERS,
  ERROR_REPORTER,
  NamespacedThrottlerStorage,
  OperationLogInterceptor,
  RedisService,
  RequestIdMiddleware,
  ServerCoreModule,
} from "@uniplate/server-core";
import {
  AuthModule,
  buildCoreGuardProviders,
  SysLogModule,
  ThrottlerIdentityService,
} from "@uniplate/system-core";
import type { ThrottleTrackerRequest } from "@uniplate/system-core";
import { ControllersModule } from "@/controllers.module";
import { MetricsModule } from "@/metrics/metrics.module";
import { MetricsMiddleware } from "@/metrics/metrics.middleware";
import { createPinoHttpOptions } from "@/config/logger";
import { getEnv } from "@/config/env";
import { createErrorReporter } from "@/error-reporting/create-error-reporter";
import { TracingLifecycleService } from "@/config/tracing-lifecycle.service";

@Module({
  imports: [
    ServerCoreModule, // 平台层：数据库/缓存/认证（全局守卫依赖）
    MetricsModule, // MetricsMiddleware 的宿主模块（ControllersModule 内另有同实例导入）
    ControllersModule, // 全部 HTTP 控制器
    // OPERATION_LOG_WRITER 的提供方：全局 OperationLogInterceptor 依赖它，
    // 不能靠 SysLogModule 曾经的 @Global 隐式获得（与 ControllersModule 内
    // 的 SystemModule 是同一实例，Nest 按模块类去重）
    SysLogModule,
    // 限流 tracker 需要用 JwtService 本地验签区分「登录用户 / 匿名 IP」
    AuthModule,
    // 使用异步工厂在应用初始化阶段读取 env，避免 esbuild 提升 import
    // 导致模块求值早于 main.ts 中的 dotenv.config()
    LoggerModule.forRootAsync({
      useFactory: () => ({
        pinoHttp: createPinoHttpOptions(
          process.env["NODE_ENV"] ?? "development",
        ),
      }),
    }),
    ThrottlerModule.forRootAsync({
      // 动态模块拥有独立的注入作用域，不继承 AppModule 的 imports；
      // 必须在 forRootAsync 的 imports 中显式声明 ServerCoreModule，
      // 否则 RedisService 不可见（去掉 RedisModule 的 @Global 后会 DI 失败）。
      imports: [ServerCoreModule, AuthModule],
      inject: [RedisService, ThrottlerIdentityService],
      useFactory: (
        redis: RedisService,
        throttlerIdentity: ThrottlerIdentityService,
      ) => ({
        throttlers: [
          {
            ttl: 60000, // 时间窗口：60秒
            limit: 100, // 每个窗口最大请求数
          },
        ],
        storage: new NamespacedThrottlerStorage(
          new ThrottlerStorageRedisService(redis.getClient()),
        ),
        // tracker 策略（issue #413）：合法 Access Token 按 userId，其余按
        // 客户端 IP；限流器仍在 JWT 守卫之前执行（先限流再验签）。
        getTracker: (req: Record<string, unknown>) =>
          throttlerIdentity.resolveTracker(
            req as unknown as ThrottleTrackerRequest,
          ),
      }),
    }),
  ],
  providers: [
    {
      provide: ERROR_REPORTER,
      // dotenv 已在 main 入口加载；在工厂执行期读取 env，避免 esbuild 提升 import
      // 导致模块求值早于环境变量就绪。
      useFactory: () => {
        const env = getEnv();
        return createErrorReporter({
          nodeEnv: env.NODE_ENV,
          dsn: env.SENTRY_DSN,
          environment: env.SENTRY_ENVIRONMENT,
          release: env.SENTRY_RELEASE,
        });
      },
    },
    // ── 全局管道 / 过滤器 / 拦截器（与测试构建器共用） ──
    ...CORE_GLOBAL_PROVIDERS,
    // 应用关闭时 flush 尚未导出的 OpenTelemetry span
    TracingLifecycleService,
    // 先注册为普通 provider，入口层才能在信号关闭时取得与全局拦截器相同的实例，
    // 在 Prisma/Redis 断开前显式 drain 操作日志队列
    OperationLogInterceptor,
    // 操作日志通过 OPERATION_LOG_WRITER（system-core 实现）落库，放在拦截器链末尾
    {
      provide: APP_INTERCEPTOR,
      useExisting: OperationLogInterceptor,
    },
    // ── 全局守卫（顺序由 system-core 的 CORE_GUARDS 统一维护） ──
    ...buildCoreGuardProviders(),
  ],
})
export class AppModule implements NestModule {
  /** 注册全局中间件 */
  configure(consumer: MiddlewareConsumer) {
    // 为所有路由注入 Request-Id，并在守卫之前开始统计 HTTP 指标
    consumer.apply(RequestIdMiddleware, MetricsMiddleware).forRoutes("*");
  }
}

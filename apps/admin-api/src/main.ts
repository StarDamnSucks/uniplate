/**
 * @file Admin API 应用入口文件
 *
 * 负责启动 NestJS 应用并配置全局中间件：
 * - Cookie 解析器
 * - 请求参数验证管道（class-validator）
 * - Swagger API 文档
 * - CORS 跨域配置
 * - 安全头 / 压缩 / 请求体大小限制
 *
 * 全局管道、拦截器、过滤器与守卫统一在 app.module.ts 中通过
 * APP_PIPE / APP_INTERCEPTOR / APP_FILTER / APP_GUARD 注册，便于依赖注入与测试复用。
 */

// 必须保持为第一个 import：内部先加载 .env 并启动 OpenTelemetry，
// 之后才会求值 AppModule / express / ioredis / @prisma/client。
import "./bootstrap-tracing";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "@/app.module";
import {
  CORS_ALLOWED_HEADERS,
  CORS_EXPOSED_HEADERS,
  resolveCorsOrigins,
} from "@/config/cors";
import { validateEnv } from "@/config/env";
import { SwaggerModule } from "@nestjs/swagger";
import { createOpenApiDocument } from "@/config/swagger";
import { shutdownTracing } from "@/config/tracing";
import { Logger } from "@nestjs/common";
import { Logger as PinoLogger } from "nestjs-pino";
import cookieParser from "cookie-parser";
import compression from "compression";
import helmet from "helmet";
import type { NextFunction, Request, Response } from "express";
import type { NestExpressApplication } from "@nestjs/platform-express";
import {
  createRequestTimeoutMiddleware,
  OperationLogInterceptor,
} from "@uniplate/server-core";
import { LoginLogWriter, LogRetentionService } from "@uniplate/system-core";
import { registerGracefulShutdown } from "@/config/graceful-shutdown";
import { HealthService } from "@/health.service";

// BigInt 序列化在 ResponseTransformInterceptor 中处理，避免修改全局原型影响第三方库

/**
 * 启动应用的主函数
 *
 * 配置并启动 NestJS 应用，注册全局管道、拦截器、过滤器和守卫
 */
async function bootstrap() {
  // 集中校验环境变量，缺失或格式错误时在启动阶段快速失败
  const env = validateEnv();

  // Swagger 生产环境默认关闭，避免暴露接口与数据模型
  const swaggerEnabled =
    env.NODE_ENV !== "production" || env.SWAGGER_ENABLED === "true";

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false, // 禁用默认 body parser，手动配置 limit
    bufferLogs: true, // 先缓冲日志，待 pino 初始化后统一输出
  });

  app.useLogger(app.get(PinoLogger));

  // E2E 复用外部 API 时用于校验目标确实是测试环境，避免误连开发库
  if (env.NODE_ENV === "test") {
    app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader("X-Uniplate-E2E", "1");
      next();
    });
  }

  // 仅在明确配置受信代理时启用，避免客户端伪造 X-Forwarded-For 污染审计 IP
  const trustProxy = env.TRUST_PROXY;
  if (trustProxy) {
    const value =
      trustProxy === "true"
        ? true
        : trustProxy === "false"
          ? 0
          : /^\d+$/.test(trustProxy)
            ? Number(trustProxy)
            : trustProxy;
    app.getHttpAdapter().getInstance().set("trust proxy", value);
  }

  // 启用 HTTP 压缩（>1KB 的响应自动 gzip），显著减少传输体积
  app.use(compression({ threshold: 1024 }));

  // 启用安全头（X-Content-Type-Options, X-Frame-Options 等）。
  // Swagger UI 依赖 inline script，仅对 /swagger 关闭 CSP，避免全局削弱 CSP。
  const secureHeaders = helmet();
  const swaggerHeaders = helmet({ contentSecurityPolicy: false });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const middleware =
      swaggerEnabled && req.path.startsWith("/swagger")
        ? swaggerHeaders
        : secureHeaders;
    return middleware(req, res, next);
  });

  // 启用 CORS 跨域支持（支持逗号分隔的多源配置）
  const corsOrigins = resolveCorsOrigins(env.CORS_ORIGIN);
  // 携带 credentials 时不能直接使用 "*"；origin: true 会回显请求 Origin。
  // env.ts 已在启动阶段拒绝该组合，这里再关闭 credentials 兜底，
  // 避免绕过校验的调用方把任意 Origin 反射成受信来源。
  const allowAllOrigins = corsOrigins.includes("*");
  app.enableCors({
    origin: allowAllOrigins ? true : corsOrigins,
    credentials: !allowAllOrigins,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: CORS_ALLOWED_HEADERS,
    // 前端要读取请求 ID 才能把报错与后端日志对上
    exposedHeaders: CORS_EXPOSED_HEADERS,
    // 预检结果缓存 10 分钟，减少 OPTIONS 往返
    maxAge: 600,
  });

  // 启用 Cookie 解析，用于读取 refreshToken 和 csrfToken
  app.use(cookieParser());

  // 请求级超时：覆盖后续 body 解析与业务处理，超时返回统一 503 错误体
  app.use(createRequestTimeoutMiddleware(env.REQUEST_TIMEOUT_MS));

  // 全局验证管道 / 拦截器 / 过滤器已在 app.module.ts 中通过 APP_* 注册

  // 配置 Swagger API 文档（生产环境默认关闭，避免暴露接口与数据模型）
  if (swaggerEnabled) {
    SwaggerModule.setup("/swagger", app, createOpenApiDocument(app));
  }

  // 限制请求体大小，防止恶意大 payload 攻击。
  // 通过 adapter 注册（而不是 app 直接 import express）：platform-express@11
  // 与应用的 `express` 依赖同为 @5（当前 5.2.1，lockfile 只有一份实现），
  // useBodyParser 统一使用 adapter 绑定的版本，避免 body parser 与 HTTP 运行时脱节。
  // Express 中间件始终在 NestJS 管道之前执行，此处注册顺序不影响请求处理流程。
  app.useBodyParser("json", { limit: "1mb" });
  app.useBodyParser("urlencoded", { limit: "1mb", extended: true });

  const port = env.PORT;
  const operationLogs = app.get(OperationLogInterceptor);
  const loginLogs = app.get(LoginLogWriter);
  const logRetention = app.get(LogRetentionService);
  const health = app.get(HealthService);
  await app.listen(port);
  // 关闭顺序需显式编排：停止接收请求并等待在途请求 → 并发 drain 日志 →
  // app.close() 释放 Prisma/Redis，避免 Nest 默认的 onModuleDestroy 先断开连接
  registerGracefulShutdown({
    httpServer: app.getHttpServer(),
    onShutdownStart: () => health.beforeApplicationShutdown(),
    drains: [
      () => operationLogs.drain(),
      () => loginLogs.drain(),
      () => logRetention.drain(),
    ],
    closeApp: () => app.close(),
  });
  const logger = new Logger("Bootstrap");
  logger.log(`运行环境: ${env.NODE_ENV}`);
  logger.log(`Admin API running on http://localhost:${port}`);
  if (swaggerEnabled) {
    logger.log(`Swagger docs at http://localhost:${port}/swagger`);
  }
  // 启动时检测错过窗口并补跑；不阻塞监听，内部已兜底异常
  void logRetention.catchUpMissedWindow().catch((error: unknown) => {
    logger.warn(
      `启动补跑日志保留任务失败：${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  });
}

bootstrap().catch(async (error) => {
  await shutdownTracing().catch(() => undefined);
  const logger = new Logger("Bootstrap");
  logger.error(
    "Admin API 启动失败",
    error instanceof Error ? error.stack : String(error),
  );
  process.exit(1);
});

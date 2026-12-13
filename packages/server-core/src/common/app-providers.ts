/**
 * @file 核心全局 provider 定义
 *
 * 生产 AppModule 与各测试 App 构建器共用同一份全局组件装配，
 * 避免 ValidationPipe / 拦截器 / 异常过滤器在多处重复配置导致行为漂移。
 *
 * 注意：OperationLogInterceptor 依赖 operation-log-writer 的 OPERATION_LOG_WRITER
 * （system-core 提供真实 Prisma 实现），因此不包含在此数组内，由生产 AppModule
 * 单独注册在拦截器链末尾。
 */

import { ValidationPipe } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { AllExceptionsFilter } from "./filters/all-exceptions.filter";
import { RequestContextInterceptor } from "./interceptors/request-context.interceptor";
import { ResponseTransformInterceptor } from "./interceptors/response-transform.interceptor";

/**
 * 全局管道 / 过滤器 / 拦截器 provider 列表
 *
 * 顺序约定：RequestContextInterceptor 必须位于 ResponseTransformInterceptor 之前，
 * 以便统一响应格式时用户上下文已经写入 AsyncLocalStorage。
 */
export const CORE_GLOBAL_PROVIDERS = [
  {
    provide: APP_PIPE,
    useFactory: () =>
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
  },
  {
    provide: APP_FILTER,
    useClass: AllExceptionsFilter,
  },
  {
    provide: APP_INTERCEPTOR,
    useClass: RequestContextInterceptor,
  },
  {
    provide: APP_INTERCEPTOR,
    useClass: ResponseTransformInterceptor,
  },
] as const;

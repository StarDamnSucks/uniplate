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

import { BadRequestException, ValidationPipe } from "@nestjs/common";
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { ERROR_CODES } from "@uniplate/contracts";
import { AllExceptionsFilter } from "./filters/all-exceptions.filter";
import { IdempotencyInterceptor } from "./interceptors/idempotency.interceptor";
import { RequestContextInterceptor } from "./interceptors/request-context.interceptor";
import { ResponseTransformInterceptor } from "./interceptors/response-transform.interceptor";
import { collectValidationMessages } from "./utils/validation-errors";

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
        // 默认实现只返回 "Bad Request Exception"，字段级信息全部丢失。
        // 这里把嵌套错误拍平成「字段: 消息」，响应体仍是统一的错误格式。
        exceptionFactory: (errors) => {
          const message = collectValidationMessages(errors).join("; ");
          return new BadRequestException({
            code: ERROR_CODES.BAD_REQUEST,
            message: message || "请求参数校验失败",
          });
        },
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
  {
    provide: APP_INTERCEPTOR,
    useClass: IdempotencyInterceptor,
  },
] as const;

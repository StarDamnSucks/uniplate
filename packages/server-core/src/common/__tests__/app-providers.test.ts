/**
 * @file 全局 provider 装配单元测试
 *
 * 锁定 CORE_GLOBAL_PROVIDERS 的组成与拦截器顺序：
 * RequestContextInterceptor 必须先于 ResponseTransformInterceptor 执行，
 * 否则响应包装阶段读不到 AsyncLocalStorage 中的用户上下文。
 */

import { describe, expect, it } from "vitest";
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { CORE_GLOBAL_PROVIDERS } from "../app-providers";
import { AllExceptionsFilter } from "../filters/all-exceptions.filter";
import { IdempotencyInterceptor } from "../interceptors/idempotency.interceptor";
import { RequestContextInterceptor } from "../interceptors/request-context.interceptor";
import { ResponseTransformInterceptor } from "../interceptors/response-transform.interceptor";

describe("CORE_GLOBAL_PROVIDERS", () => {
  it("应包含全局管道、异常过滤器与三个拦截器", () => {
    const tokens = CORE_GLOBAL_PROVIDERS.map((provider) => provider.provide);

    expect(tokens.filter((token) => token === APP_PIPE)).toHaveLength(1);
    expect(tokens.filter((token) => token === APP_FILTER)).toHaveLength(1);
    expect(tokens.filter((token) => token === APP_INTERCEPTOR)).toHaveLength(3);

    const classes = CORE_GLOBAL_PROVIDERS.flatMap((provider) =>
      "useClass" in provider ? [provider.useClass] : [],
    );
    expect(classes).toContain(AllExceptionsFilter);
    expect(classes).toContain(RequestContextInterceptor);
    expect(classes).toContain(ResponseTransformInterceptor);
    expect(classes).toContain(IdempotencyInterceptor);
  });

  it("拦截器顺序应固定为上下文 → 响应转换 → 幂等", () => {
    const interceptorClasses = CORE_GLOBAL_PROVIDERS.filter(
      (provider) => provider.provide === APP_INTERCEPTOR,
    ).map((provider) => ("useClass" in provider ? provider.useClass : null));

    expect(interceptorClasses).toEqual([
      RequestContextInterceptor,
      ResponseTransformInterceptor,
      IdempotencyInterceptor,
    ]);
  });
});

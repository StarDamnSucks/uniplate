/**
 * @file 请求上下文拦截器测试
 *
 * 该拦截器是审计字段自动填充的唯一上下文来源（行覆盖此前仅 22%）。
 */
import { of, throwError } from "rxjs";
import { lastValueFrom } from "rxjs";
import type { CallHandler, ExecutionContext } from "@nestjs/common";

import { RequestContextInterceptor } from "../request-context.interceptor";
import { requestContextStore } from "../../request-context";

/** 构造只带 user 的最小 ExecutionContext */
function contextFor(user?: { id: string; username?: string }) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as unknown as ExecutionContext;
}

function handlerReturning(run: () => unknown): CallHandler {
  return {
    handle: () => {
      // 在 handle 内部读取，模拟 service/Prisma 扩展的取上下文时机
      const seen = requestContextStore.getStore();
      run();
      return of(seen);
    },
  } as unknown as CallHandler;
}

describe("RequestContextInterceptor", () => {
  const interceptor = new RequestContextInterceptor();

  it("已认证请求应在下游可读取 userId/username", async () => {
    const value = await lastValueFrom(
      interceptor.intercept(
        contextFor({ id: "7", username: "admin" }),
        handlerReturning(() => {}),
      ),
    );

    expect(value).toEqual({ userId: "7", username: "admin" });
  });

  it("username 缺失时应回退为空串", async () => {
    const value = await lastValueFrom(
      interceptor.intercept(
        contextFor({ id: "8" }),
        handlerReturning(() => {}),
      ),
    );

    expect(value).toEqual({ userId: "8", username: "" });
  });

  it("应保留中间件写入的 requestId，供慢查询等日志使用", async () => {
    const value = await requestContextStore.run({ requestId: "req-1" }, () =>
      lastValueFrom(
        interceptor.intercept(
          contextFor({ id: "7", username: "admin" }),
          handlerReturning(() => {}),
        ),
      ),
    );

    expect(value).toEqual({
      requestId: "req-1",
      userId: "7",
      username: "admin",
    });
  });

  it("未认证请求应放行且不建立上下文", async () => {
    const value = await lastValueFrom(
      interceptor.intercept(contextFor(undefined), handlerReturning(() => {})),
    );

    expect(value).toBeUndefined();
  });

  it("下游抛错时上下文不应泄漏到后续调用", async () => {
    await expect(
      lastValueFrom(
        interceptor.intercept(
          contextFor({ id: "9", username: "u" }),
          {
            handle: () => throwError(() => new Error("boom")),
          } as unknown as CallHandler,
        ),
      ),
    ).rejects.toThrow("boom");

    expect(requestContextStore.getStore()).toBeUndefined();
  });
});

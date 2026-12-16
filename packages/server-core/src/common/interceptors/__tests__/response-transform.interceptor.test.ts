/**
 * @file 响应格式转换单元测试
 *
 * 测试 ResponseTransformInterceptor 将数据包装为统一格式：
 * { code: 0, message: 'ok', data: T }
 */

import { Stream } from "node:stream";
import type { ExecutionContext } from "@nestjs/common";
import { firstValueFrom, of } from "rxjs";
import { ResponseTransformInterceptor } from "../response-transform.interceptor";

/** 构造带响应对象的最小执行上下文 */
function createContext(
  response: { statusCode?: number; headersSent?: boolean } = {},
): ExecutionContext {
  const httpResponse = {
    statusCode: 200,
    headersSent: false,
    ...response,
  };
  return {
    switchToHttp: () => ({
      getResponse: () => httpResponse,
    }),
  } as unknown as ExecutionContext;
}

/** 用给定的返回值构造 CallHandler */
function createHandler(data: unknown) {
  return { handle: () => of(data) };
}

describe("ResponseTransformInterceptor", () => {
  let interceptor: ResponseTransformInterceptor<any>;

  beforeEach(() => {
    interceptor = new ResponseTransformInterceptor();
  });

  it("应将对象数据包装为统一响应格式", async () => {
    const result = await firstValueFrom(
      interceptor.intercept(createContext(), createHandler({ name: "test" })),
    );

    expect(result).toEqual({
      code: 0,
      message: "ok",
      data: { name: "test" },
    });
  });

  it("应正确包装 null 数据", async () => {
    const result = await firstValueFrom(
      interceptor.intercept(createContext(), createHandler(null)),
    );

    expect(result).toEqual({ code: 0, message: "ok", data: null });
  });

  it("undefined 应归一为 data: null", async () => {
    const result = await firstValueFrom(
      interceptor.intercept(createContext(), createHandler(undefined)),
    );

    expect(result).toEqual({ code: 0, message: "ok", data: null });
  });

  it("204 不应返回响应体", async () => {
    const result = await firstValueFrom(
      interceptor.intercept(
        createContext({ statusCode: 204 }),
        createHandler({ ignored: true }),
      ),
    ).catch(() => "EMPTY");

    expect(result).toBe("EMPTY");
  });

  it("响应已发出（@Res()）时不应再次包装", async () => {
    const result = await firstValueFrom(
      interceptor.intercept(
        createContext({ headersSent: true }),
        createHandler(undefined),
      ),
    ).catch(() => "EMPTY");

    expect(result).toBe("EMPTY");
  });

  it("流式响应应原样透传", async () => {
    const stream = Stream.Readable.from(["chunk"]);
    const result = await firstValueFrom(
      interceptor.intercept(createContext(), createHandler(stream)),
    );

    expect(result).toBe(stream);
  });

  it("同一对象在兄弟分支重复出现时不应误判为循环引用", async () => {
    const shared = { id: BigInt(1), name: "shared" };
    const result = await firstValueFrom(
      interceptor.intercept(
        createContext(),
        createHandler({ first: shared, second: shared }),
      ),
    );

    expect(result.data).toEqual({
      first: { id: "1", name: "shared" },
      second: { id: "1", name: "shared" },
    });
  });

  it("应正确包装数组数据", async () => {
    const result = await firstValueFrom(
      interceptor.intercept(createContext(), createHandler([1, 2, 3])),
    );

    expect(result).toEqual({ code: 0, message: "ok", data: [1, 2, 3] });
  });
});

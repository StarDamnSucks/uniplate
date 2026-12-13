/**
 * @file 响应格式转换单元测试
 *
 * 测试 ResponseTransformInterceptor 将数据包装为统一格式：
 * { code: 0, message: 'ok', data: T }
 */

import { ResponseTransformInterceptor } from "../response-transform.interceptor";
import { of } from "rxjs";

describe("ResponseTransformInterceptor", () => {
  let interceptor: ResponseTransformInterceptor<any>;

  beforeEach(() => {
    interceptor = new ResponseTransformInterceptor();
  });

  it("应将对象数据包装为统一响应格式", async () => {
    const mockContext = {} as any;
    const mockCallHandler = {
      handle: () => of({ name: "test" }),
    };

    await new Promise<void>((resolve) => {
      interceptor
        .intercept(mockContext, mockCallHandler)
        .subscribe((result) => {
          expect(result).toEqual({
            code: 0,
            message: "ok",
            data: { name: "test" },
          });
          resolve();
        });
    });
  });

  it("应正确包装 null 数据", async () => {
    const mockContext = {} as any;
    const mockCallHandler = {
      handle: () => of(null),
    };

    await new Promise<void>((resolve) => {
      interceptor
        .intercept(mockContext, mockCallHandler)
        .subscribe((result) => {
          expect(result).toEqual({
            code: 0,
            message: "ok",
            data: null,
          });
          resolve();
        });
    });
  });

  it("同一对象在兄弟分支重复出现时不应误判为循环引用", async () => {
    const shared = { id: BigInt(1), name: "shared" };
    const mockContext = {} as any;
    const mockCallHandler = {
      handle: () => of({ first: shared, second: shared }),
    };

    await new Promise<void>((resolve) => {
      interceptor
        .intercept(mockContext, mockCallHandler)
        .subscribe((result) => {
          expect(result.data).toEqual({
            first: { id: "1", name: "shared" },
            second: { id: "1", name: "shared" },
          });
          resolve();
        });
    });
  });

  it("应正确包装数组数据", async () => {
    const mockContext = {} as any;
    const mockCallHandler = {
      handle: () => of([1, 2, 3]),
    };

    await new Promise<void>((resolve) => {
      interceptor
        .intercept(mockContext, mockCallHandler)
        .subscribe((result) => {
          expect(result).toEqual({
            code: 0,
            message: "ok",
            data: [1, 2, 3],
          });
          resolve();
        });
    });
  });
});

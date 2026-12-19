/**
 * @file 操作日志拦截器单元测试
 *
 * 测试 OperationLogInterceptor 的行为：
 * - 未标记 @BizLog 时直接跳过
 * - 标记 @BizLog 时记录操作日志到数据库
 * - 敏感字段自动脱敏（password、token、secret）
 * - HTTP 方法到数字编码的映射
 */

import { OperationLogInterceptor } from "../operation-log.interceptor";
import { maskSensitiveFields } from "../../utils/mask-sensitive-field";
import { encodeRequestMethod } from "../../utils/operation-log-builder";
import { Reflector } from "@nestjs/core";
import { of } from "rxjs";

const mockWrite = vi.fn().mockResolvedValue(undefined);
const mockWriteDeadLetter = vi.fn().mockResolvedValue(undefined);
const mockGetDeptName = vi.fn().mockResolvedValue("测试部门");
const mockWriter = {
  write: mockWrite,
  writeDeadLetter: mockWriteDeadLetter,
  getDeptName: mockGetDeptName,
};

describe("OperationLogInterceptor", () => {
  let interceptor: OperationLogInterceptor;
  let reflector: Reflector;

  beforeEach(() => {
    reflector = new Reflector();
    interceptor = new OperationLogInterceptor(reflector, mockWriter);
    vi.clearAllMocks();
  });

  function createContext(overrides: any = {}) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({
          method: "POST",
          url: "/test",
          body: { username: "admin", password: "secret123" },
          user: { id: "1", username: "admin", deptId: "10" },
          ip: "127.0.0.1",
          ...overrides,
        }),
      }),
      getClass: () => ({ name: "TestController" }),
      getHandler: () => ({ name: "testMethod" }),
    } as any;
  }

  it("无 BizLog 元数据时应直接放行", () => {
    const context = createContext();
    const handler = { handle: () => of("result") };
    const spy = vi.spyOn(handler, "handle");

    interceptor.intercept(context, handler);

    expect(spy).toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it("有 BizLog 元数据时应记录操作日志", async () => {
    const handler = () => {};
    Reflect.defineMetadata(
      "bizLog",
      { businessType: 1, module: "测试" },
      handler,
    );

    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: "POST",
          url: "/test",
          body: { data: "test" },
          user: { id: "1", username: "admin", deptId: "10" },
          headers: {},
          ip: "127.0.0.1",
        }),
      }),
      getClass: () => ({ name: "TestController" }),
      getHandler: () => handler,
    } as any;

    const callHandler = { handle: () => of("result") };

    // saveLog 是 fire-and-forget（tap + .catch），需要等待异步写入完成
    await new Promise<void>((resolve) => {
      interceptor.intercept(context, callHandler).subscribe(() => {
        void (async () => {
          // 等待异步 saveLog 完成
          await vi.waitFor(() => expect(mockWrite).toHaveBeenCalled());
          // 上方 waitFor 已确认写入被调用
          const callArgs = mockWrite.mock.calls[0]![0];
          expect(callArgs.businessType).toBe(1);
          expect(callArgs.requestModule).toBe("测试");
          expect(callArgs.status).toBe(1);
          expect(callArgs.costTime).toBeGreaterThanOrEqual(0);
          resolve();
        })();
      });
    });
  });

  it("部门名查询失败时仍写入日志（部门名为空）", async () => {
    mockGetDeptName.mockRejectedValueOnce(new Error("boom"));
    const handler = () => {};
    Reflect.defineMetadata(
      "bizLog",
      { businessType: 1, module: "测试" },
      handler,
    );
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: "POST",
          url: "/test",
          body: { data: "test" },
          user: { id: "1", username: "admin", deptId: "10" },
          headers: {},
          ip: "127.0.0.1",
        }),
      }),
      getClass: () => ({ name: "TestController" }),
      getHandler: () => handler,
    } as any;
    const callHandler = { handle: () => of("result") };

    await new Promise<void>((resolve) => {
      interceptor.intercept(context, callHandler).subscribe(() => {
        void (async () => {
          await vi.waitFor(() => expect(mockWrite).toHaveBeenCalled());
          expect(mockGetDeptName).toHaveBeenCalledWith("10");
          expect(mockWrite.mock.calls[0]![0].deptName).toBe("");
          resolve();
        })();
      });
    });
  });

  it("应用关闭时应等待未完成的日志写入", async () => {
    let resolveCreate: (() => void) | undefined;
    mockWrite.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveCreate = resolve;
        }),
    );

    const handler = () => {};
    Reflect.defineMetadata(
      "bizLog",
      { businessType: 1, module: "测试" },
      handler,
    );

    const context = createContext({
      user: { id: "1", username: "admin", deptId: null },
      headers: {},
    });
    // createContext 的 getHandler 返回固定对象，这里替换为带元数据的 handler
    context.getHandler = () => handler;

    const subscription = interceptor
      .intercept(context, { handle: () => of("result") })
      .subscribe();

    await vi.waitFor(() => expect(mockWrite).toHaveBeenCalled());

    let shutdownDone = false;
    const shutdown = interceptor.onApplicationShutdown().then(() => {
      shutdownDone = true;
    });

    await Promise.resolve();
    expect(shutdownDone).toBe(false);

    resolveCreate?.();
    await shutdown;
    expect(shutdownDone).toBe(true);

    subscription.unsubscribe();
  });

  it("匿名请求不应写操作日志（防公开接口被刷写）", async () => {
    const handler = () => {};
    Reflect.defineMetadata(
      "bizLog",
      { businessType: 10, module: "认证" },
      handler,
    );

    const context = {
      switchToHttp: () => ({
        getRequest: () => ({
          method: "POST",
          url: "/auth/login",
          body: { username: "login_user", password: "***" },
          user: undefined,
          headers: {},
          ip: "127.0.0.1",
        }),
      }),
      getClass: () => ({ name: "AuthController" }),
      getHandler: () => handler,
    } as any;

    const callHandler = { handle: () => of("result") };

    await new Promise<void>((resolve) => {
      interceptor.intercept(context, callHandler).subscribe(() => {
        // 匿名 @BizLog 请求直接放行、不落库（旧实现会写 userId=0 的日志行）
        setTimeout(() => {
          expect(mockWrite).not.toHaveBeenCalled();
          resolve();
        }, 0);
      });
    });
  });

  it("应自动脱敏敏感字段（password、token、secret）", () => {
    const body = {
      username: "admin",
      password: "mypassword",
      token: "abc123",
      secret: "topsecret",
      normalField: "value",
    };

    // 使用独立的脱敏工具函数测试
    const result = maskSensitiveFields(body) as Record<string, any>;

    expect(result["username"]).toBe("admin");
    expect(result["password"]).toBe("***");
    expect(result["token"]).toBe("***");
    expect(result["secret"]).toBe("***");
    expect(result["normalField"]).toBe("value");
  });

  it("应递归脱敏嵌套对象中的敏感字段", () => {
    const body = {
      user: {
        name: "admin",
        password: "secret123",
      },
      data: {
        token: "abc",
        value: "ok",
      },
    };

    const result = maskSensitiveFields(body) as Record<string, any>;

    expect(result["user"].name).toBe("admin");
    expect(result["user"].password).toBe("***");
    expect(result["data"].token).toBe("***");
    expect(result["data"].value).toBe("ok");
  });

  it("非对象类型的 body 应原样返回", () => {
    expect(maskSensitiveFields(null)).toBeNull();
    expect(maskSensitiveFields("string")).toBe("string");
    expect(maskSensitiveFields(123)).toBe(123);
  });

  it("HTTP 方法应正确映射为数字编码", () => {
    // getRequestMethod 已提取为 encodeRequestMethod 工具函数
    expect(encodeRequestMethod("GET")).toBe(0);
    expect(encodeRequestMethod("POST")).toBe(1);
    expect(encodeRequestMethod("PUT")).toBe(2);
    expect(encodeRequestMethod("DELETE")).toBe(3);
    expect(encodeRequestMethod("PATCH")).toBe(4);
    expect(encodeRequestMethod("UNKNOWN")).toBe(0);
  });
});

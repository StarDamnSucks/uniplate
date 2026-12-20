/**
 * @file 全局异常过滤器单元测试
 *
 * 测试 AllExceptionsFilter 对不同类型异常的处理：
 * - HttpException：使用其原始状态码和消息
 * - 普通异常：返回 500 和通用错误消息
 * - UnauthorizedException：返回 401
 */

import { AllExceptionsFilter } from "../all-exceptions.filter";
import { HttpException, HttpStatus } from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";
import type {
  ErrorReport,
  ErrorReporter,
} from "../../error-reporting/error-reporter";

describe("AllExceptionsFilter", () => {
  let filter: AllExceptionsFilter;
  let mockResponse: any;
  let mockRequest: any;
  let mockHost: any;

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    filter = new AllExceptionsFilter();
    // 模拟 Express 响应对象
    mockResponse = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    mockRequest = { headers: {} };
    mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => mockRequest,
      }),
    };
  });

  it("错误体应携带 RequestIdMiddleware 注入的 X-Request-Id", () => {
    mockRequest.headers["x-request-id"] = "req-123";
    const exception = new HttpException("Not Found", HttpStatus.NOT_FOUND);

    filter.catch(exception, mockHost);

    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10004,
      message: "Not Found",
      data: null,
      requestId: "req-123",
    });
  });

  it("X-Request-Id 为数组时取第一个值", () => {
    mockRequest.headers["x-request-id"] = ["req-1", "req-2"];

    filter.catch(new HttpException("boom", HttpStatus.BAD_REQUEST), mockHost);

    expect(mockResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "req-1" }),
    );
  });

  it("HttpException 应使用其原始状态码和消息", () => {
    const exception = new HttpException("Not Found", HttpStatus.NOT_FOUND);

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(404);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10004,
      message: "Not Found",
      data: null,
    });
  });

  it("响应已发送时不应再次写入（避免 ERR_HTTP_HEADERS_SENT）", () => {
    mockResponse.headersSent = true;

    filter.catch(new Error("late failure"), mockHost);

    expect(mockResponse.status).not.toHaveBeenCalled();
    expect(mockResponse.json).not.toHaveBeenCalled();
  });

  it("HttpException 携带成功码 0 时应回退为 HTTP 状态对应的错误码", () => {
    const exception = new HttpException(
      { code: ERROR_CODES.OK, message: "boom" },
      HttpStatus.BAD_REQUEST,
    );

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: ERROR_CODES.BAD_REQUEST,
      message: "boom",
      data: null,
    });
  });

  it("普通异常在开发环境返回原始错误消息", () => {
    vi.stubEnv("NODE_ENV", "development");
    // 非 HTTP 异常（如数据库错误）只在本地开发环境返回原始消息
    const exception = new Error("Unexpected error");

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(500);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10000,
      message: "Unexpected error",
      data: null,
    });
  });

  it("普通异常在非开发环境应隐藏内部错误信息", () => {
    vi.stubEnv("NODE_ENV", "test");
    const exception = new Error("relation sys_user does not exist");

    filter.catch(exception, mockHost);

    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10000,
      message: "服务器内部错误",
      data: null,
    });
  });

  it("生产环境异常日志不含堆栈，且消息经过脱敏", () => {
    vi.stubEnv("NODE_ENV", "production");
    const errorSpy = vi
      .spyOn((filter as any).logger, "error")
      .mockImplementation(() => undefined);
    const exception = Object.assign(
      new Error(
        "Invalid `prisma.sysUser.create()` invocation at /app/src/user.ts " +
          "password=secret123",
      ),
      { name: "PrismaClientKnownRequestError" },
    );

    filter.catch(exception, mockHost);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    // 上方已断言恰好调用一次
    const [message, stack] = errorSpy.mock.calls[0]!;
    expect(stack).toBeUndefined();
    expect(message).toContain("PrismaClientKnownRequestError");
    expect(message).not.toContain("secret123");
    expect(message).not.toContain("sysUser");
    expect(message).not.toContain("/app/src");
  });

  it("开发环境异常日志保留堆栈", () => {
    vi.stubEnv("NODE_ENV", "development");
    const errorSpy = vi
      .spyOn((filter as any).logger, "error")
      .mockImplementation(() => undefined);
    const exception = new Error("boom");

    filter.catch(exception, mockHost);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls[0]![1]).toBe(exception.stack);
  });

  it("Prisma P2002 应映射为 409", () => {
    const exception = Object.assign(new Error("Unique constraint"), {
      code: "P2002",
    });

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(409);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10006,
      message: "数据已存在",
      data: null,
    });
  });

  it("Prisma P2003 应映射为 400", () => {
    const exception = Object.assign(new Error("Foreign key"), {
      code: "P2003",
    });

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
  });

  it("Prisma P2025 应映射为 404", () => {
    const exception = Object.assign(new Error("Record not found"), {
      code: "P2025",
    });

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(404);
  });

  it("body-parser PayloadTooLargeError 应返回 413", () => {
    const exception = Object.assign(new Error("request entity too large"), {
      status: 413,
      type: "entity.too.large",
    });

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(413);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10007,
      message: "请求体过大",
      data: null,
    });
  });

  it("Prisma P2000/P2004 应映射为 400", () => {
    for (const code of ["P2000", "P2004"]) {
      mockResponse.status.mockClear();
      mockResponse.json.mockClear();
      const exception = Object.assign(new Error("constraint"), { code });

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(400);
    }
  });

  it("Prisma P2011/P2023 应映射为 400", () => {
    for (const code of ["P2011", "P2023"]) {
      mockResponse.status.mockClear();
      mockResponse.json.mockClear();
      const exception = Object.assign(new Error("invalid data"), { code });

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(400);
    }
  });

  it("Prisma P2014 应映射为 409", () => {
    const exception = Object.assign(new Error("required relation"), {
      code: "P2014",
    });

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(409);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10006,
      message: "关联数据仍被引用，无法完成操作",
      data: null,
    });
  });

  it("SQLSTATE 23514 应映射为 400", () => {
    const exception = Object.assign(
      new Error('ConnectorError ... code: "23514"'),
      { name: "PrismaClientUnknownRequestError" },
    );

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10001,
      message: "数据完整性约束校验失败",
      data: null,
    });
  });

  it("Prisma P2034/P2028 应映射为 409 并发冲突", () => {
    for (const code of ["P2034", "P2028"]) {
      mockResponse.status.mockClear();
      mockResponse.json.mockClear();
      const exception = Object.assign(new Error("Transaction conflict"), {
        code,
      });

      filter.catch(exception, mockHost);

      expect(mockResponse.status).toHaveBeenCalledWith(409);
      expect(mockResponse.json).toHaveBeenCalledWith({
        code: 10006,
        message: "并发冲突，请重试",
        data: null,
      });
    }
  });

  it("HttpException 携带业务错误码时应原样使用", () => {
    const exception = new HttpException(
      {
        code: ERROR_CODES.AUTH_INVALID_CREDENTIALS,
        message: "用户名或密码错误",
      },
      HttpStatus.UNAUTHORIZED,
    );

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(401);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: ERROR_CODES.AUTH_INVALID_CREDENTIALS, message: "用户名或密码错误",
      data: null,
    });
  });

  it("非生产环境的 5xx HttpException 也应写错误日志", () => {
    vi.stubEnv("NODE_ENV", "test");
    const errorSpy = vi
      .spyOn((filter as any).logger, "error")
      .mockImplementation(() => undefined);
    const exception = new HttpException(
      "upstream failed",
      HttpStatus.SERVICE_UNAVAILABLE,
    );

    filter.catch(exception, mockHost);

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(mockResponse.status).toHaveBeenCalledWith(503);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: "upstream failed",
      data: null,
    });
  });

  it("UnauthorizedException 应返回 401", () => {
    const { UnauthorizedException } = require("@nestjs/common");
    const exception = new UnauthorizedException("Invalid token");

    filter.catch(exception, mockHost);

    expect(mockResponse.status).toHaveBeenCalledWith(401);
    expect(mockResponse.json).toHaveBeenCalledWith({
      code: 10002,
      message: "Invalid token",
      data: null,
    });
  });
});

describe("AllExceptionsFilter 错误聚合上报", () => {
  let mockResponse: any;
  let mockRequest: any;
  let mockHost: any;
  let reporter: { report: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    reporter = { report: vi.fn() };
    mockResponse = {
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    mockRequest = { headers: {} };
    mockHost = {
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => mockRequest,
      }),
    };
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** 创建注入 mock 上报器的过滤器 */
  function createFilter(): AllExceptionsFilter {
    return new AllExceptionsFilter(reporter as unknown as ErrorReporter);
  }

  it("5xx 应上报脱敏后的异常与请求上下文，且不带请求对象", () => {
    vi.stubEnv("NODE_ENV", "production");
    const filter = createFilter();
    mockRequest.headers["x-request-id"] = "req-500";
    mockRequest.headers["authorization"] = "Bearer header-secret";
    mockRequest.headers["cookie"] = "session=cookie-secret";
    mockRequest.method = "POST";
    mockRequest.route = { path: "/sys-users/:id" };
    mockRequest.baseUrl = "";
    mockRequest.user = { id: "42" };
    mockRequest.body = { password: "body-secret" };
    mockRequest.query = { token: "query-secret" };
    const exception = Object.assign(
      new Error(
        "Invalid `prisma.sysUser.create()` invocation at /app/src/user.ts password=error-secret",
      ),
      { name: "PrismaClientKnownRequestError" },
    );

    filter.catch(exception, mockHost);

    expect(reporter.report).toHaveBeenCalledTimes(1);
    const report = reporter.report.mock.calls[0]![0] as ErrorReport;
    expect(report).toMatchObject({
      type: "PrismaClientKnownRequestError",
      context: {
        statusCode: 500,
        requestId: "req-500",
        route: "/sys-users/:id",
        method: "POST",
        userId: "42",
      },
    });
    expect(report.message).toContain("password=***");
    expect(report.message).not.toContain("sysUser");
    expect(report.stack).toEqual(expect.any(String));
    expect(Object.keys(report).sort()).toEqual([
      "context",
      "message",
      "stack",
      "type",
    ]);
    const serialized = JSON.stringify(report);
    for (const secret of [
      "error-secret",
      "body-secret",
      "query-secret",
      "header-secret",
      "cookie-secret",
      "/app/src",
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("4xx 与映射后的 Prisma 业务错误不上报", () => {
    vi.stubEnv("NODE_ENV", "production");
    const filter = createFilter();

    filter.catch(
      new HttpException("bad request", HttpStatus.BAD_REQUEST),
      mockHost,
    );
    filter.catch(
      new HttpException("forbidden", HttpStatus.FORBIDDEN),
      mockHost,
    );
    filter.catch(
      Object.assign(new Error("Unique constraint"), { code: "P2002" }),
      mockHost,
    );

    expect(reporter.report).not.toHaveBeenCalled();
  });

  it("5xx HttpException 也会上报", () => {
    vi.stubEnv("NODE_ENV", "production");
    const filter = createFilter();
    mockRequest.headers["x-request-id"] = "req-503";
    mockRequest.method = "GET";
    mockRequest.route = { path: "/health" };

    filter.catch(
      new HttpException("upstream failed", HttpStatus.SERVICE_UNAVAILABLE),
      mockHost,
    );

    expect(reporter.report).toHaveBeenCalledTimes(1);
    expect(reporter.report.mock.calls[0]![0]).toMatchObject({
      type: "HttpException",
      message: "upstream failed",
      context: {
        statusCode: 503,
        requestId: "req-503",
        route: "/health",
        method: "GET",
      },
    });
  });

  it("非 Error 异常也会脱敏上报", () => {
    vi.stubEnv("NODE_ENV", "production");
    const filter = createFilter();
    mockRequest.headers["x-request-id"] = "req-unknown";

    filter.catch("raw failure password=raw-secret", mockHost);

    const report = reporter.report.mock.calls[0]![0] as ErrorReport;
    expect(report.type).toBe("UnknownException");
    expect(report.message).toContain("password=***");
    expect(report.message).not.toContain("raw-secret");
    expect(report.stack).toBeUndefined();
    expect(report.context).toEqual({
      statusCode: 500,
      requestId: "req-unknown",
    });
  });

  it("缺少路由模板时使用不含查询串的 path，并丢弃非法 requestId", () => {
    vi.stubEnv("NODE_ENV", "production");
    const filter = createFilter();
    mockRequest.headers["x-request-id"] = "token=req-secret";
    mockRequest.method = "GET";
    mockRequest.path = "/sys-users";
    mockRequest.originalUrl = "/sys-users?token=query-secret";

    filter.catch(new Error("boom"), mockHost);

    const report = reporter.report.mock.calls[0]![0] as ErrorReport;
    expect(report.context).toEqual({
      statusCode: 500,
      route: "/sys-users",
      method: "GET",
    });
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain("req-secret");
    expect(serialized).not.toContain("query-secret");
  });

  it("上报器同步抛错或返回 rejected Promise 都不影响 500 响应", async () => {
    const syncFilter = new AllExceptionsFilter({
      report: () => {
        throw new Error("transport down");
      },
    });
    expect(() => syncFilter.catch(new Error("boom"), mockHost)).not.toThrow();
    expect(mockResponse.status).toHaveBeenCalledWith(500);
    expect(mockResponse.json).toHaveBeenCalled();

    const asyncReporter = {
      report: vi.fn(() => Promise.reject(new Error("transport down"))),
    };
    const asyncFilter = new AllExceptionsFilter(
      asyncReporter as unknown as ErrorReporter,
    );
    expect(() => asyncFilter.catch(new Error("boom"), mockHost)).not.toThrow();
    await Promise.resolve();
    expect(asyncReporter.report).toHaveBeenCalledTimes(1);
  });

  it("响应已发送或默认未配置上报器时不写入/不抛错", () => {
    const filter = createFilter();
    mockResponse.headersSent = true;
    filter.catch(new Error("late failure"), mockHost);
    expect(reporter.report).not.toHaveBeenCalled();

    const noopFilter = new AllExceptionsFilter();
    mockResponse.headersSent = false;
    expect(() => noopFilter.catch(new Error("boom"), mockHost)).not.toThrow();
  });
});

/**
 * @file 全局异常过滤器
 *
 * 捕获应用中所有未处理的异常，统一转换为标准响应格式：
 * { code: number, message: string, data: null, requestId?: string }
 *
 * 处理策略：
 * - HttpException：使用其状态码和错误消息（响应体自带注册表内的 code 时优先使用）
 * - Prisma 常见错误：映射为 400 / 404 / 409，请求体超限映射为 413
 * - 其他异常：返回 500 状态码和通用错误消息
 *
 * 安全策略：
 * - 生产环境隐藏详细错误信息，防止泄露表名、字段名等敏感信息
 * - 业务异常（4xx）保留用户友好的错误消息
 * - 服务器异常（5xx）统一返回通用错误消息
 */

import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
  Inject,
} from "@nestjs/common";
import { Request, Response } from "express";
import {
  fallbackErrorCode,
  isErrorCode,
  type ErrorCode,
} from "@uniplate/contracts";
import { REQUEST_ID_PATTERN } from "../constants/request-id";
import {
  ERROR_REPORTER,
  NOOP_ERROR_REPORTER,
  type ErrorReport,
  type ErrorReportContext,
  type ErrorReporter,
} from "../error-reporting/error-reporter";
import type { AuthenticatedRequest } from "../types/authenticated-request";
import {
  sanitizeErrorText,
  sanitizeRoutePath,
  sanitizeStackTrace,
} from "../utils/sanitize-error-text";

/** 将常见 Prisma 错误码映射为 HTTP 状态与通用消息 */
function mapPrismaError(
  exception: Error,
): { status: number; message: string } | undefined {
  // CHECK 约束/触发器在 Prisma 6 + PostgreSQL 中常抛 UnknownRequestError（无 code）
  if (
    exception.name === "PrismaClientUnknownRequestError" &&
    (exception.message.includes("23514") ||
      exception.message.includes("violates check constraint"))
  ) {
    return {
      status: HttpStatus.BAD_REQUEST,
      message: "数据完整性约束校验失败",
    };
  }

  // lock_timeout（55P03）在 Prisma 6 中同样表现为 UnknownRequestError
  if (
    exception.name === "PrismaClientUnknownRequestError" &&
    (exception.message.includes("55P03") ||
      exception.message.includes("lock timeout"))
  ) {
    return {
      status: HttpStatus.CONFLICT,
      message: "并发冲突，请重试",
    };
  }

  const code = (exception as { code?: unknown }).code;
  if (typeof code !== "string") return undefined;
  switch (code) {
    case "P2000":
      return { status: HttpStatus.BAD_REQUEST, message: "字段值超出允许范围" };
    case "P2011":
      return { status: HttpStatus.BAD_REQUEST, message: "必填字段不能为空" };
    case "P2023":
      return { status: HttpStatus.BAD_REQUEST, message: "参数格式无效" };
    case "P2004":
      return { status: HttpStatus.BAD_REQUEST, message: "数据库约束不满足" };
    case "P2002":
      return { status: HttpStatus.CONFLICT, message: "数据已存在" };
    case "P2003":
      return { status: HttpStatus.BAD_REQUEST, message: "关联数据不存在" };
    case "P2014":
      return {
        status: HttpStatus.CONFLICT,
        message: "关联数据仍被引用，无法完成操作",
      };
    case "P2034":
      return { status: HttpStatus.CONFLICT, message: "并发冲突，请重试" };
    case "P2028":
      return { status: HttpStatus.CONFLICT, message: "并发冲突，请重试" };
    case "P2025":
      return { status: HttpStatus.NOT_FOUND, message: "数据不存在" };
    default:
      return undefined;
  }
}

/** 解析可安全上报的 requestId；缺失或格式非法时返回 undefined */
function resolveReportRequestId(
  incoming?: string | string[],
): string | undefined {
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  return candidate && REQUEST_ID_PATTERN.test(candidate)
    ? candidate
    : undefined;
}

/** 读取上报用 route：优先 Express 路由模板，其次不含查询串的 path */
function resolveReportRoute(request: Request | undefined): string | undefined {
  if (!request) return undefined;
  const candidate = request as unknown as {
    route?: { path?: unknown };
    baseUrl?: unknown;
    path?: unknown;
  };
  const route = candidate.route;
  if (route && typeof route.path === "string" && route.path.length > 0) {
    const baseUrl =
      typeof candidate.baseUrl === "string" ? candidate.baseUrl : "";
    return sanitizeRoutePath(`${baseUrl}${route.path}`);
  }
  return sanitizeRoutePath(candidate.path);
}

/** 读取上报用 HTTP 方法，仅保留合法的大写 token */
function resolveReportMethod(request: Request | undefined): string | undefined {
  const method = request?.method;
  return typeof method === "string" && /^[A-Z]{1,16}$/.test(method)
    ? method
    : undefined;
}

/** 读取上报用用户 ID（不包含用户名、角色、部门等身份信息） */
function resolveReportUserId(request: Request | undefined): string | undefined {
  const id = (request as AuthenticatedRequest | undefined)?.user?.id;
  if (typeof id !== "string" || id.length === 0) return undefined;
  return id.slice(0, 128);
}

/** 将任意异常转换为脱敏后的上报 payload */
function buildErrorReport(
  exception: unknown,
  context: ErrorReportContext,
): ErrorReport {
  if (exception instanceof Error) {
    const type = sanitizeErrorText(exception.name, 100) || "Error";
    const message = sanitizeErrorText(exception.message) || type;
    const stack = sanitizeStackTrace(exception.stack);
    return {
      type,
      message,
      ...(stack ? { stack } : {}),
      context,
    };
  }

  let rawMessage: string;
  if (exception === null) {
    rawMessage = "null";
  } else if (
    typeof exception === "string" ||
    typeof exception === "number" ||
    typeof exception === "boolean" ||
    typeof exception === "bigint" ||
    typeof exception === "symbol" ||
    typeof exception === "undefined"
  ) {
    rawMessage = String(exception);
  } else {
    rawMessage = "Unknown exception";
  }
  return {
    type: "UnknownException",
    message: sanitizeErrorText(rawMessage) || "Unknown exception",
    context,
  };
}

/**
 * 全局异常过滤器
 *
 * 使用 @Catch() 装饰器捕获所有类型的异常，
 * 将异常信息转换为统一的 API 响应格式返回给客户端。
 */
@Catch()
@Injectable()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  /** 错误聚合上报器；未配置时使用无操作实现 */
  private readonly errorReporter: ErrorReporter;

  /**
   * @param errorReporter - 由 admin-api 在 production 装配的上报器；测试/未配置时为 no-op
   */
  constructor(
    @Optional() @Inject(ERROR_REPORTER) errorReporter?: ErrorReporter,
  ) {
    this.errorReporter = errorReporter ?? NOOP_ERROR_REPORTER;
  }

  /**
   * 将脱敏后的异常交给聚合上报器
   *
   * 上报失败绝不能影响原始错误响应；兼容同步抛错与异步 rejected Promise。
   *
   * @param exception - 捕获到的原始异常
   * @param context - 仅含白名单字段的请求上下文
   */
  private reportException(
    exception: unknown,
    context: ErrorReportContext,
  ): void {
    try {
      const report = buildErrorReport(exception, context);
      const result = this.errorReporter.report(report) as unknown;
      if (
        result !== null &&
        (typeof result === "object" || typeof result === "function") &&
        typeof (result as { then?: unknown }).then === "function"
      ) {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // 聚合服务故障不得影响原始错误响应
    }
  }

  /**
   * 记录异常摘要
   *
   * 生产环境只写异常名与脱敏后的消息，堆栈仅在开发环境输出：
   * Prisma/PostgreSQL 的堆栈可能带表名、约束名甚至参数值。
   *
   * @param prefix - 日志前缀
   * @param exception - 捕获到的异常
   */
  private logException(prefix: string, exception: unknown): void {
    if (exception instanceof Error) {
      const summary = `${prefix} ${exception.name}: ${sanitizeErrorText(exception.message)}`;
      if (process.env["NODE_ENV"] === "development") {
        this.logger.error(summary, exception.stack);
      } else {
        this.logger.error(summary);
      }
      return;
    }

    this.logger.error(`${prefix} ${sanitizeErrorText(String(exception))}`);
  }

  /**
   * 异常处理方法
   *
   * @param exception - 捕获到的异常对象
   * @param host - 参数宿主，提供对当前执行上下文的访问
   */
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const httpResponse = ctx.getResponse<Response>(); // 重命名避免与 exception.getResponse() 遮蔽
    const httpRequest = ctx.getRequest<Request>();

    // 响应已发出时（例如请求超时中间件已写入 503）不能再写第二次，
    // 否则会抛 ERR_HTTP_HEADERS_SENT 并把原错误掩盖掉。
    if (httpResponse.headersSent) return;

    // 日志、错误响应与聚合上报共用同一个 Request-Id
    const rawRequestId = httpRequest?.headers?.["x-request-id"];
    const requestId = Array.isArray(rawRequestId)
      ? rawRequestId[0]
      : rawRequestId;

    // 判断异常类型并获取对应的 HTTP 状态码
    let status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;
    // 业务异常（BizException）自带错误码；其余按 HTTP 状态映射到通用错误码，
    // 保证响应体的 code 永远是注册表里的值，而不是裸 HTTP 状态。
    let bizCode: ErrorCode | undefined;

    // 提取错误消息，统一为字符串格式
    let message: string;
    if (exception instanceof HttpException) {
      const exceptionResponse = exception.getResponse();
      // 优先从响应体中提取消息，支持对象格式和数组格式的错误响应
      if (typeof exceptionResponse === "string") {
        message = exceptionResponse;
      } else {
        const resp = exceptionResponse as Record<string, unknown>;
        if (typeof resp["code"] === "number" && isErrorCode(resp["code"])) {
          bizCode = resp["code"];
        }
        if (Array.isArray(resp["message"])) {
          // class-validator 返回的多字段验证错误为数组格式，统一拼接为字符串
          message = (resp["message"] as string[]).join("; ");
        } else {
          message = (resp["message"] as string) || exception.message;
        }
      }

      // HttpException 的消息通常是主动抛出的安全文案（如 503 健康检查）。
      // 5xx 无论环境都写日志（非生产同样需要堆栈定位），仅生产环境隐藏消息。
      if (status >= 500) {
        if (process.env["NODE_ENV"] === "production") {
          message = "服务器内部错误";
        }
        this.logException("Server error:", exception);
      } else if (process.env["NODE_ENV"] === "production" && status >= 400) {
        // 精确匹配 Prisma 错误码（如 P2002 表示唯一约束冲突）并替换为通用提示
        // 避免误伤正常错误消息中的关键词（如 "constraint" 出现在业务校验消息中）
        if (exception instanceof Error && "code" in exception) {
          const prismaCode = (exception as { code: string }).code;
          if (/^P\d{4}$/.test(prismaCode)) {
            message = "数据校验失败";
          }
        }
      }
    } else if (exception instanceof Error) {
      // body-parser 的 PayloadTooLargeError 不是 HttpException，
      // 需要识别 status/type 返回 413，避免误报为 500。
      const errorWithStatus = exception as Error & {
        status?: number;
        statusCode?: number;
        type?: string;
      };
      if (
        errorWithStatus.type === "entity.too.large" ||
        errorWithStatus.status === HttpStatus.PAYLOAD_TOO_LARGE ||
        errorWithStatus.statusCode === HttpStatus.PAYLOAD_TOO_LARGE
      ) {
        status = HttpStatus.PAYLOAD_TOO_LARGE;
        message = "请求体过大";
      } else {
        // 非 HTTP 异常（如数据库错误、ORM 错误等）
        const prismaMapping = mapPrismaError(exception);
        if (prismaMapping) {
          status = prismaMapping.status;
          message = prismaMapping.message;
          if (process.env["NODE_ENV"] !== "production") {
            this.logger.debug(
              `${status} ${sanitizeErrorText(exception.message)}`,
            );
          }
        } else {
          // 非开发环境隐藏详细错误信息，防止泄露表名、字段名、SQL 片段等敏感信息；
          // 日志始终记录，堆栈只在开发环境输出（见 logException）。
          message =
            process.env["NODE_ENV"] === "development"
              ? exception.message
              : "服务器内部错误";
          this.logException("Unhandled exception:", exception);
        }
      }
    } else {
      // 非 Error 类型的异常（如 string、number）
      this.logException("Unknown exception:", exception);
      message =
        process.env["NODE_ENV"] === "development"
          ? `未知异常: ${String(exception)}`
          : "服务器内部错误";
    }

    // 非生产环境记录 4xx 业务错误，便于排查认证/权限问题（生产环境避免日志噪音）
    if (
      process.env["NODE_ENV"] !== "production" &&
      status >= 400 &&
      status < 500
    ) {
      this.logger.debug(`${status} ${message}`);
    }

    // 5xx 统一进入错误聚合；4xx 属于可预期业务错误，不制造告警噪音。
    // 上报内容只包含脱敏后的异常摘要与白名单上下文，不传请求对象/请求体/请求头。
    if (status >= 500) {
      const context: ErrorReportContext = { statusCode: status };
      const safeRequestId = resolveReportRequestId(requestId);
      if (safeRequestId) context.requestId = safeRequestId;
      const route = resolveReportRoute(httpRequest);
      if (route) context.route = route;
      const method = resolveReportMethod(httpRequest);
      if (method) context.method = method;
      const userId = resolveReportUserId(httpRequest);
      if (userId) context.userId = userId;
      this.reportException(exception, context);
    }

    // 返回统一格式的错误响应
    httpResponse.status(status).json({
      code: bizCode ?? fallbackErrorCode(status),
      message,
      data: null,
      ...(requestId ? { requestId } : {}),
    });
  }
}

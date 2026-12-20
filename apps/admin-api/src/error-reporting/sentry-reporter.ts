/**
 * @file Sentry 兼容的错误事件构建与上报器
 *
 * 只通过显式白名单字段构建 Sentry Event：异常类型、脱敏消息、脱敏堆栈帧，
 * 以及 requestId / route / method / statusCode / userId。不会附加原始请求对象、
 * 请求头、Cookie、查询串或请求体；即使调用方传入未脱敏文本，这里也会再次
 * 通过 `sanitizeErrorText` / `sanitizeStackTrace` 兜底。
 */

import { randomBytes } from "node:crypto";
import { Logger } from "@nestjs/common";
import {
  REQUEST_ID_PATTERN,
  sanitizeErrorText,
  sanitizeRoutePath,
  sanitizeStackTrace,
  type ErrorReport,
  type ErrorReporter,
} from "@uniplate/server-core";

/** 面向 Sentry 的堆栈帧（字段遵循 Sentry Event Payload 协议） */
export interface SentryStackFrame {
  /** 函数名（已脱敏） */
  function?: string;
  /** 文件路径（已替换为脱敏占位符） */
  filename: string;
  /** 行号 */
  lineno: number;
  /** 列号 */
  colno: number;
  /** 是否标记为业务代码帧 */
  in_app: boolean;
}

/** Sentry 异常条目 */
export interface SentryExceptionValue {
  type: string;
  value: string;
  mechanism: { type: string; handled: boolean };
  stacktrace?: { frames: SentryStackFrame[] };
}

/** 写入 Envelope 的 Sentry 事件 */
export interface SentryErrorEvent {
  event_id: string;
  timestamp: number;
  platform: "node";
  level: "error";
  environment: string;
  release: string;
  exception: { values: SentryExceptionValue[] };
  tags: Record<string, string>;
  user?: { id: string };
}

/** 错误事件传输器（HTTP Envelope 或测试用 mock） */
export interface SentryTransport {
  /**
   * 发送一条事件
   *
   * @param event - 已脱敏的 Sentry 事件
   * @returns 可为同步或异步；失败由上报器兜底
   */
  send(event: SentryErrorEvent): void | Promise<void>;
}

/** 可注入的告警日志器（便于测试静默/断言） */
export interface SentryLogger {
  warn(message: string): void;
}

/** 用于判断 transport 返回值是否为 thenable */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * 将 V8 堆栈文本解析为 Sentry 堆栈帧
 *
 * 输入应已通过 `sanitizeStackTrace` 处理。V8 帧顺序为「最新 -> 最旧」，
 * Sentry 要求 frames 按「最旧 -> 最新」排列，因此解析后反转。
 *
 * @param stack - 脱敏后的多行堆栈
 * @returns 堆栈帧；无法解析时返回空数组
 */
export function parseStackFrames(stack?: string): SentryStackFrame[] {
  if (typeof stack !== "string" || stack.length === 0) return [];

  const frames: SentryStackFrame[] = [];
  for (const rawLine of stack.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("at ")) continue;
    const match = /^at\s+(?:(.*?)\s+\()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!match) continue;

    let functionName = match[1]?.trim();
    let filename = match[2]!;
    // V8 对匿名 async 帧可能输出 `at async /path/file.ts:1:1`（没有括号）
    if (!functionName && filename.startsWith("async ")) {
      functionName = "async";
      filename = filename.slice("async ".length);
    }
    const lineno = Number(match[3]);
    const colno = Number(match[4]);
    if (!Number.isFinite(lineno) || !Number.isFinite(colno)) continue;

    frames.push({
      ...(functionName ? { function: functionName } : {}),
      filename,
      lineno,
      colno,
      in_app: true,
    });
  }

  // 只保留最靠近崩溃点的 100 帧，再按 Sentry 顺序反转
  return frames.slice(0, 100).reverse();
}

/**
 * 构建 Sentry 兼容的错误事件
 *
 * @param error - 异常上报数据（会再次脱敏作为纵深防御）
 * @param environment - 上报环境（production / staging 等）
 * @param release - 发布版本
 * @returns 只含白名单字段的 Sentry 事件
 */
export function buildSentryErrorEvent(
  error: ErrorReport,
  environment: string,
  release: string,
): SentryErrorEvent {
  const type = sanitizeErrorText(error.type, 100) || "Error";
  const message = sanitizeErrorText(error.message) || type;
  const stack = sanitizeStackTrace(error.stack);
  const frames = parseStackFrames(stack);

  const tags: Record<string, string> = {};
  if (
    typeof error.context.requestId === "string" &&
    REQUEST_ID_PATTERN.test(error.context.requestId)
  ) {
    tags["request_id"] = error.context.requestId;
  }
  const route = sanitizeRoutePath(error.context.route);
  if (route) tags["route"] = route;
  if (
    typeof error.context.method === "string" &&
    /^[A-Z]{1,16}$/.test(error.context.method)
  ) {
    tags["http_method"] = error.context.method;
  }
  tags["status_code"] = String(error.context.statusCode);

  const exception: SentryExceptionValue = {
    type,
    value: message,
    mechanism: { type: "uniplate.all-exceptions-filter", handled: true },
    ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
  };

  const userId =
    typeof error.context.userId === "string" && error.context.userId.length > 0
      ? error.context.userId.slice(0, 128)
      : undefined;

  return {
    event_id: randomBytes(16).toString("hex"),
    timestamp: Math.floor(Date.now() / 1000),
    platform: "node",
    level: "error",
    environment,
    release,
    exception: { values: [exception] },
    tags,
    ...(userId ? { user: { id: userId } } : {}),
  };
}

/** Sentry 错误上报器配置 */
export interface SentryErrorReporterOptions {
  environment: string;
  release: string;
  transport: SentryTransport;
  logger?: SentryLogger | undefined;
}

/**
 * Sentry 兼容的错误上报器
 *
 * 构建事件后交给注入的 transport；同步/异步发送失败只做节流告警，绝不向
 * 调用方抛出，保证异常过滤器始终能返回原错误响应。
 */
export class SentryErrorReporter implements ErrorReporter {
  private readonly logger: SentryLogger;

  private lastFailureLogAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly options: SentryErrorReporterOptions) {
    this.logger = options.logger ?? new Logger(SentryErrorReporter.name);
  }

  /**
   * 上报一条脱敏异常
   *
   * @param report - 脱敏后的异常上报数据
   */
  report(report: ErrorReport): void {
    try {
      const event = buildSentryErrorEvent(
        report,
        this.options.environment,
        this.options.release,
      );
      const result = this.options.transport.send(event) as unknown;
      if (isThenable(result)) {
        void Promise.resolve(result).catch(() => this.logFailure());
      }
    } catch {
      this.logFailure();
    }
  }

  /** 上报发送失败时输出通用告警，最多每分钟一条（不输出 payload/DSN） */
  private logFailure(): void {
    const now = Date.now();
    if (now - this.lastFailureLogAt < 60_000) return;
    this.lastFailureLogAt = now;
    this.logger.warn("错误上报发送失败（已忽略）");
  }
}

/**
 * @file 链路追踪上下文与后台任务 span 辅助
 *
 * 业务代码只通过 `@opentelemetry/api` 访问当前上下文：
 * - 未启用 OTel SDK 时 API 默认是 no-op，不产生任何外部行为差异；
 * - pino 日志通过 {@link getTraceLogFields} 自动附带 trace_id / span_id，
 *   后台任务额外附带 job_run_id；
 * - 定时任务/后台作业通过 {@link runInJobSpan} 包一次完整执行，
 *   span 上记录 job.name、job.run_id 与 job.type 属性。
 */

import { randomUUID } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  context,
  isSpanContextValid,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from "@opentelemetry/api";

/** 请求 ID 在 HTTP server span 上的属性名 */
export const TRACE_ATTRIBUTE_REQUEST_ID = "http.request_id";

/** 后台任务名称属性 */
export const TRACE_ATTRIBUTE_JOB_NAME = "job.name";

/** 后台任务单次执行标识属性 */
export const TRACE_ATTRIBUTE_JOB_RUN_ID = "job.run_id";

/** 后台任务类型属性 */
export const TRACE_ATTRIBUTE_JOB_TYPE = "job.type";

/** 后台任务 span 类型 */
export type JobSpanType = "scheduled" | "background" | "task";

/** 后台任务 span 选项 */
export interface JobSpanOptions {
  /** 任务名（同时用于 span 名称 `job.<name>` 与 job.name 属性） */
  name: string;
  /** 任务类型，默认 background */
  type?: JobSpanType;
  /** 外部已有的执行标识（如日志清理 taskId）；未传时生成 UUID */
  runId?: string;
  /** 额外 span 属性；job.* 保留属性始终以框架写入为准 */
  attributes?: Attributes;
}

/** pino 日志 mixin 追加的链路字段 */
export interface TraceLogFields {
  /** W3C trace id（32 位十六进制） */
  trace_id?: string;
  /** 当前 span id（16 位十六进制） */
  span_id?: string;
  /** 当前后台任务执行标识（仅后台任务 span 内存在） */
  job_run_id?: string;
}

interface JobContext {
  runId: string;
  name: string;
}

/** 后台任务上下文：用于日志 mixin 附带 job_run_id */
const jobContextStore = new AsyncLocalStorage<JobContext>();

/**
 * 读取当前活动 span 对应的日志字段
 *
 * 未启用 OTel SDK 或当前没有有效 span 时返回空对象，
 * 保证关闭追踪时 pino 日志格式与原来完全一致。
 *
 * @returns pino mixin 可合并的链路字段
 */
export function getTraceLogFields(): TraceLogFields {
  const span = trace.getSpan(context.active());
  if (!span) return {};

  const spanContext = span.spanContext();
  if (!isSpanContextValid(spanContext)) return {};

  const fields: TraceLogFields = {
    trace_id: spanContext.traceId,
    span_id: spanContext.spanId,
  };
  const job = jobContextStore.getStore();
  if (job) {
    fields.job_run_id = job.runId;
  }
  return fields;
}

/**
 * 把 X-Request-Id 写入当前活动 span
 *
 * 无活动 span（未启用 OTel）时为无操作。
 *
 * @param requestId - 本次请求使用的 Request-Id
 */
export function setRequestIdOnActiveSpan(requestId: string): void {
  trace.getActiveSpan()?.setAttribute(TRACE_ATTRIBUTE_REQUEST_ID, requestId);
}

/**
 * 在当前活动 span 上记录异常并标记 ERROR
 *
 * 适用于异常已被本层捕获/转为状态、但 span 仍需体现失败的场景；
 * 无活动 span（未启用 OTel）时为无操作。
 *
 * @param error - 捕获到的异常，非 Error 值会转字符串记录
 */
export function recordActiveSpanError(error: unknown): void {
  const span = trace.getActiveSpan();
  if (!span) return;
  span.recordException(error instanceof Error ? error : String(error));
  span.setStatus({
    code: SpanStatusCode.ERROR,
    message: error instanceof Error ? error.message : String(error),
  });
}

/**
 * 读取当前后台任务的执行标识
 *
 * @returns 后台任务 span 内的 run id；普通请求或任务外返回 undefined
 */
export function getCurrentJobRunId(): string | undefined {
  return jobContextStore.getStore()?.runId;
}

/**
 * 在后台任务 span 内执行一次任务
 *
 * 每次执行生成独立的 run id（或使用调用方提供的 runId），并写入
 * span 属性与异步上下文。任务抛错时记录异常与 ERROR 状态后原样抛出，
 * span 始终会结束；未启用 OTel 时退化为 no-op，但仍返回同一 run id。
 *
 * @param options - 任务名称、类型、runId 与额外属性
 * @param fn - 实际任务逻辑，接收本次执行的 runId
 * @returns 任务逻辑的返回值
 */
export async function runInJobSpan<T>(
  options: JobSpanOptions,
  fn: (runId: string) => T | Promise<T>,
): Promise<T> {
  const runId = options.runId ?? randomUUID();
  const type = options.type ?? "background";
  const tracer = trace.getTracer("uniplate");
  const attributes: Attributes = {
    ...options.attributes,
    [TRACE_ATTRIBUTE_JOB_NAME]: options.name,
    [TRACE_ATTRIBUTE_JOB_RUN_ID]: runId,
    [TRACE_ATTRIBUTE_JOB_TYPE]: type,
  };

  return tracer.startActiveSpan(
    `job.${options.name}`,
    { kind: SpanKind.INTERNAL, attributes },
    (span: Span) =>
      jobContextStore.run({ runId, name: options.name }, async () => {
        try {
          return await fn(runId);
        } catch (error) {
          recordActiveSpanError(error);
          throw error;
        } finally {
          span.end();
        }
      }),
  );
}

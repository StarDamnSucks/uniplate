/**
 * @file 链路追踪上下文与后台任务 span 辅助测试
 */

import { context, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import {
  getCurrentJobRunId,
  getTraceLogFields,
  recordActiveSpanError,
  runInJobSpan,
  setRequestIdOnActiveSpan,
  TRACE_ATTRIBUTE_JOB_NAME,
  TRACE_ATTRIBUTE_JOB_RUN_ID,
  TRACE_ATTRIBUTE_JOB_TYPE,
  TRACE_ATTRIBUTE_REQUEST_ID,
} from "../trace-context";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TRACE_ID_PATTERN = /^[0-9a-f]{32}$/;
const SPAN_ID_PATTERN = /^[0-9a-f]{16}$/;

describe("trace-context", () => {
  let exporter: InMemorySpanExporter;
  let provider: TracerProvider;
  let contextManager: AsyncLocalStorageContextManager;

  beforeAll(() => {
    contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);
  });

  afterAll(() => {
    contextManager.disable();
    context.disable();
  });

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    trace.setGlobalTracerProvider(provider);
  });

  afterEach(async () => {
    trace.disable();
    await provider.shutdown();
  });

  it("未配置追踪时日志字段为空且辅助函数无副作用", async () => {
    trace.disable();

    expect(getTraceLogFields()).toEqual({});
    expect(getCurrentJobRunId()).toBeUndefined();
    expect(() => setRequestIdOnActiveSpan("req-noop")).not.toThrow();
    expect(() => recordActiveSpanError(new Error("ignored"))).not.toThrow();

    const runId = await runInJobSpan({ name: "noop" }, async (id) => {
      // no-op tracer 的 span context 无效，不应向日志注入空 trace_id
      expect(getTraceLogFields()).toEqual({});
      return id;
    });
    expect(runId).toMatch(UUID_PATTERN);
    expect(getCurrentJobRunId()).toBeUndefined();
    expect(exporter.getFinishedSpans()).toEqual([]);
  });

  it("后台任务 span 写入 job 属性与 run id，并在任务内附带日志字段", async () => {
    let capturedRunId = "";
    const result = await runInJobSpan(
      {
        name: "log-retention",
        type: "scheduled",
        attributes: {
          "custom.attr": 1,
          // 保留属性不能被调用方覆盖
          [TRACE_ATTRIBUTE_JOB_NAME]: "hijack",
        },
      },
      async (runId) => {
        capturedRunId = runId;
        expect(getCurrentJobRunId()).toBe(runId);
        const fields = getTraceLogFields();
        expect(fields.trace_id).toMatch(TRACE_ID_PATTERN);
        expect(fields.span_id).toMatch(SPAN_ID_PATTERN);
        expect(fields.job_run_id).toBe(runId);
        return "done";
      },
    );

    expect(result).toBe("done");
    expect(capturedRunId).toMatch(UUID_PATTERN);
    expect(getCurrentJobRunId()).toBeUndefined();
    expect(getTraceLogFields()).toEqual({});

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe("job.log-retention");
    expect(span.kind).toBe(SpanKind.INTERNAL);
    expect(span.attributes).toMatchObject({
      "custom.attr": 1,
      [TRACE_ATTRIBUTE_JOB_NAME]: "log-retention",
      [TRACE_ATTRIBUTE_JOB_RUN_ID]: capturedRunId,
      [TRACE_ATTRIBUTE_JOB_TYPE]: "scheduled",
    });
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it("支持复用调用方 runId，未指定类型时默认为 background", async () => {
    let captured = "";
    await runInJobSpan(
      { name: "log-cleanup", runId: "task-123" },
      async (runId) => {
        captured = runId;
        expect(getTraceLogFields().job_run_id).toBe("task-123");
      },
    );

    expect(captured).toBe("task-123");
    const span = exporter.getFinishedSpans()[0]!;
    expect(span.attributes[TRACE_ATTRIBUTE_JOB_RUN_ID]).toBe("task-123");
    expect(span.attributes[TRACE_ATTRIBUTE_JOB_TYPE]).toBe("background");
  });

  it("任务抛错时记录异常与 ERROR 状态并原样抛出", async () => {
    const cause = new Error("boom");
    await expect(
      runInJobSpan({ name: "failing" }, async () => {
        throw cause;
      }),
    ).rejects.toBe(cause);

    const span = exporter.getFinishedSpans()[0]!;
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.status.message).toBe("boom");
    expect(span.events.some((event) => event.name === "exception")).toBe(true);
    expect(getCurrentJobRunId()).toBeUndefined();
  });

  it("非 Error 抛出值转为字符串记录", async () => {
    await expect(
      runInJobSpan({ name: "failing-string" }, async () =>
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- 验证非 Error 抛出值兜底分支
        Promise.reject("plain failure"),
      ),
    ).rejects.toBe("plain failure");

    const span = exporter.getFinishedSpans()[0]!;
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.status.message).toBe("plain failure");
  });

  it("嵌套任务结束后恢复外层 run id", async () => {
    await runInJobSpan(
      { name: "outer", runId: "outer-run" },
      async () => {
        expect(getCurrentJobRunId()).toBe("outer-run");
        await runInJobSpan(
          { name: "inner", runId: "inner-run" },
          async () => {
            expect(getCurrentJobRunId()).toBe("inner-run");
            expect(getTraceLogFields().job_run_id).toBe("inner-run");
          },
        );
        expect(getCurrentJobRunId()).toBe("outer-run");
      },
    );
    expect(exporter.getFinishedSpans().map((span) => span.name)).toEqual([
      "job.inner",
      "job.outer",
    ]);
  });

  it("setRequestIdOnActiveSpan 把 Request-Id 写入当前 span", () => {
    const tracer = trace.getTracer("test");
    const span = tracer.startSpan("http.request");
    context.with(trace.setSpan(context.active(), span), () => {
      setRequestIdOnActiveSpan("req-123");
      const fields = getTraceLogFields();
      expect(fields).toEqual({
        trace_id: span.spanContext().traceId,
        span_id: span.spanContext().spanId,
      });
    });
    span.end();

    const finished = exporter.getFinishedSpans()[0]!;
    expect(finished.attributes[TRACE_ATTRIBUTE_REQUEST_ID]).toBe("req-123");
  });

  it("recordActiveSpanError 标记当前 span，供内部吞错的定时任务调用", async () => {
    const span = trace.getTracer("test").startSpan("job.swallowed-error");
    context.with(trace.setSpan(context.active(), span), () => {
      recordActiveSpanError("swallowed");
    });
    span.end();

    const finished = exporter.getFinishedSpans()[0]!;
    expect(finished.status.code).toBe(SpanStatusCode.ERROR);
    expect(finished.status.message).toBe("swallowed");
  });
});

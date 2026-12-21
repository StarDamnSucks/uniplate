/**
 * @file 后台任务/定时任务 OpenTelemetry span 包裹测试
 */

import { Logger } from "@nestjs/common";
import { context, SpanStatusCode, trace } from "@opentelemetry/api";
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
  vi,
} from "vitest";

import { LogCleanupTaskService } from "../log/log-cleanup-task.service";
import { LogRetentionService } from "../log/log-retention.service";
import { RbacCacheService } from "../rbac/rbac-cache.service";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("后台任务 span", () => {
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
    trace.disable();
    context.disable();
  });

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    provider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter })],
    });
    trace.setGlobalTracerProvider(provider);
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    trace.disable();
    await provider.shutdown();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("日志保留定时任务每次触发包裹 job.log-retention 并写入 run id", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "30");
    const service = new LogRetentionService({} as never, {} as never);
    vi.spyOn(service, "cleanup").mockResolvedValue({
      operationLogs: 0,
      loginLogs: 0,
      truncated: false,
      conflicted: false,
    });
    vi.spyOn(service, "purgeArchives").mockResolvedValue({
      deleted: 0,
    } as never);

    await service.handleCron();

    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    const span = spans[0]!;
    expect(span.name).toBe("job.log-retention");
    expect(span.attributes["job.name"]).toBe("log-retention");
    expect(span.attributes["job.type"]).toBe("scheduled");
    expect(span.attributes["job.run_id"]).toEqual(expect.any(String));
    expect(span.attributes["job.run_id"]).not.toBe("");
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
  });

  it("定时任务重试耗尽时 span 标记 ERROR 但任务本身不崩溃", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "0");
    const service = new LogRetentionService({} as never, {} as never);
    vi.spyOn(service, "cleanup").mockRejectedValue(new Error("db down"));
    (service as unknown as { sleep: () => Promise<void> }).sleep = vi
      .fn()
      .mockResolvedValue(undefined);

    await expect(service.handleCron()).resolves.toBeUndefined();

    const span = exporter.getFinishedSpans()[0]!;
    expect(span.name).toBe("job.log-retention");
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    expect(span.status.message).toBe("db down");
  });

  it("日志批量清理后台任务复用 taskId 作为 run id", async () => {
    const store = new Map<string, string>();
    const redis = {
      set: vi.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
      get: vi.fn(async (key: string) => store.get(key) ?? null),
    };
    const callbacks: Array<() => void> = [];
    const service = new LogCleanupTaskService(
      redis as never,
      (callback) => callbacks.push(callback),
    );
    const execute = vi.fn(async () => ({
      deleted: 1,
      inserted: 1,
      truncated: false,
      conflicted: false,
    }));

    const accepted = await service.enqueue({
      domain: "operation",
      userId: "1",
      execute,
    });
    expect(callbacks).toHaveLength(1);
    callbacks.shift()!();

    await vi.waitFor(() => {
      expect(exporter.getFinishedSpans()).toHaveLength(1);
    });
    expect(execute).toHaveBeenCalledTimes(1);
    const span = exporter.getFinishedSpans()[0]!;
    expect(span.name).toBe("job.log-cleanup");
    expect(span.attributes["job.run_id"]).toBe(accepted.taskId);
    expect(span.attributes["job.type"]).toBe("background");
    expect(span.attributes["job.name"]).toBe("log-cleanup");
    expect(span.attributes["log.domain"]).toBe("operation");
    expect(span.status.code).not.toBe(SpanStatusCode.ERROR);
    expect(
      (await service.getTask(accepted.taskId, { userId: "1", isAdmin: false }))
        ?.status,
    ).toBe("completed");
  });

  it("日志批量清理任务失败时 span 标记 ERROR", async () => {
    const redis = {
      set: vi.fn().mockResolvedValue(undefined),
      get: vi.fn().mockResolvedValue(null),
    };
    const callbacks: Array<() => void> = [];
    const service = new LogCleanupTaskService(
      redis as never,
      (callback) => callbacks.push(callback),
    );
    const execute = vi.fn(async () => {
      throw new Error("archive failed");
    });

    const accepted = await service.enqueue({
      domain: "login",
      userId: "1",
      execute,
    });
    callbacks.shift()!();

    await vi.waitFor(() => {
      expect(exporter.getFinishedSpans()).toHaveLength(1);
    });
    const span = exporter.getFinishedSpans()[0]!;
    expect(span.attributes["job.run_id"]).toBe(accepted.taskId);
    expect(span.attributes["log.domain"]).toBe("login");
    expect(span.status.code).toBe(SpanStatusCode.ERROR);
    const task = await service.getTask(accepted.taskId, {
      userId: "1",
      isAdmin: false,
    });
    expect(task?.status).toBe("failed");
  });

  it("RBAC 缓存版本补递增重试包裹 job 并生成独立 run id", async () => {
    vi.useFakeTimers();
    const redis = {
      incr: vi.fn().mockRejectedValueOnce(new Error("redis down")),
      del: vi.fn().mockResolvedValue(1),
      get: vi.fn(),
      set: vi.fn(),
      execBatch: vi.fn(),
      getClient: vi.fn().mockReturnValue({
        scanStream: vi.fn(() => (async function* () {})()),
        del: vi.fn(),
      }),
    };
    const prisma = {
      sysUserRole: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new RbacCacheService(redis as never, prisma as never);

    await service.invalidateMenuCaches();
    expect(redis.incr).toHaveBeenCalledTimes(1);

    redis.incr.mockResolvedValue(1);
    await vi.advanceTimersByTimeAsync(15_000);

    const span = exporter
      .getFinishedSpans()
      .find((item) => item.name === "job.rbac-cache-version-flush");
    expect(span).toBeDefined();
    expect(span?.attributes["job.name"]).toBe("rbac-cache-version-flush");
    expect(span?.attributes["job.type"]).toBe("background");
    expect(span?.attributes["job.run_id"]).toMatch(UUID_PATTERN);
    service.onModuleDestroy();
  });
});

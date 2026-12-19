/**
 * @file 日志批量清理后台任务单元测试
 *
 * 覆盖入队立即返回、后台执行与进度更新、失败落盘、跨副本查询、
 * Redis 降级与关闭时不再启动排队任务。
 */

import { ConflictException } from "@nestjs/common";
import type {
  LogCleanupTaskExecutionResult,
  LogCleanupTaskInput,
  LogCleanupTaskProgress,
} from "../log-cleanup-task.service";
import { LogCleanupTaskService } from "../log-cleanup-task.service";

/** 可手动控制的 Promise，用于模拟耗时归档 */
function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 内存版 Redis mock，记录 set/get 调用 */
function createRedisMock() {
  const store = new Map<string, string>();
  return {
    store,
    set: vi.fn(async (key: string, value: string, _ttl?: number) => {
      store.set(key, value);
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
  };
}

/** 等待事件循环推进一个 tick */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** 构造入队参数 */
function inputWith(
  execute: LogCleanupTaskInput["execute"],
  overrides: Partial<LogCleanupTaskInput> = {},
): LogCleanupTaskInput {
  return { domain: "operation", userId: "1", execute, ...overrides };
}

const owner = { userId: "1", isAdmin: false };
const otherUser = { userId: "2", isAdmin: false };
const admin = { userId: "99", isAdmin: true };

describe("LogCleanupTaskService", () => {
  let redis: ReturnType<typeof createRedisMock>;
  let callbacks: Array<() => void>;
  let service: LogCleanupTaskService;

  beforeEach(() => {
    redis = createRedisMock();
    callbacks = [];
    service = new LogCleanupTaskService(redis as any, (callback) => {
      callbacks.push(callback);
    });
  });

  it("入队应立即返回任务 ID，归档在后台执行并上报进度", async () => {
    const deferred = createDeferred<LogCleanupTaskExecutionResult>();
    let report!: (progress: LogCleanupTaskProgress) => void;
    const execute = vi.fn(
      async (onProgress: (p: LogCleanupTaskProgress) => void) => {
        report = onProgress;
        return deferred.promise;
      },
    );

    const accepted = await service.enqueue(inputWith(execute));

    expect(accepted.taskId).toEqual(expect.any(String));
    expect(execute).not.toHaveBeenCalled();
    expect(callbacks).toHaveLength(1);
    expect((await service.getTask(accepted.taskId, owner))?.status).toBe(
      "queued",
    );

    // 触发后台任务：归档 Promise 未完成时任务处于 running
    callbacks.shift()!();
    expect(execute).toHaveBeenCalledTimes(1);
    expect((await service.getTask(accepted.taskId, owner))?.status).toBe(
      "running",
    );

    report({ deleted: 2, inserted: 2, batch: 1 });
    expect(await service.getTask(accepted.taskId, owner)).toMatchObject({
      status: "running",
      deleted: 2,
      startedAt: expect.any(String),
      finishedAt: null,
    });

    deferred.resolve({
      deleted: 5,
      inserted: 5,
      truncated: false,
      conflicted: false,
    });
    await vi.waitFor(async () => {
      expect((await service.getTask(accepted.taskId, owner))?.status).toBe(
        "completed",
      );
    });

    const done = await service.getTask(accepted.taskId, owner);
    expect(done).toMatchObject({
      taskId: accepted.taskId,
      domain: "operation",
      status: "completed",
      deleted: 5,
      truncated: false,
      conflicted: false,
      error: null,
      finishedAt: expect.any(String),
    });
    expect(done).not.toHaveProperty("userId");
    expect(done).not.toHaveProperty("updatedAt");

    // 最终状态已按顺序持久化到 Redis，并带 24 小时 TTL
    const key = `${LogCleanupTaskService.TASK_KEY_PREFIX}${accepted.taskId}`;
    expect(JSON.parse(redis.store.get(key)!)).toMatchObject({
      status: "completed",
      deleted: 5,
      userId: "1",
    });
    expect(redis.set).toHaveBeenLastCalledWith(
      key,
      expect.any(String),
      LogCleanupTaskService.TASK_TTL_SECONDS,
    );
  });

  it("执行器抛出冲突异常时应记录为 failed 并保留可读的失败原因", async () => {
    const execute = vi.fn(async () => {
      throw new ConflictException({
        code: 16002,
        message: "日志归档存在冲突，请稍后重试",
      });
    });

    const { taskId } = await service.enqueue(inputWith(execute));
    callbacks.shift()!();

    await vi.waitFor(async () => {
      expect((await service.getTask(taskId, owner))?.status).toBe("failed");
    });
    expect(await service.getTask(taskId, owner)).toMatchObject({
      status: "failed",
      error: "日志归档存在冲突，请稍后重试",
      deleted: 0,
      finishedAt: expect.any(String),
    });
  });

  it("非 HTTP 异常不应把自己的内部错误细节暴露给调用方", async () => {
    const execute = vi.fn(async () => {
      throw new Error("connection terminated: secret-host");
    });

    const { taskId } = await service.enqueue(inputWith(execute));
    callbacks.shift()!();

    await vi.waitFor(async () => {
      expect((await service.getTask(taskId, owner))?.status).toBe("failed");
    });
    const task = await service.getTask(taskId, owner);
    expect(task?.error).toBe("日志清理失败，请稍后重试");
    expect(task?.error).not.toContain("secret-host");
  });

  it("其他副本可通过 Redis 查询任务，但仅发起人或管理员可见", async () => {
    const execute = vi.fn(async () => ({
      deleted: 3,
      inserted: 3,
      truncated: true,
      conflicted: true,
    }));
    const { taskId } = await service.enqueue(
      inputWith(execute, { domain: "login" }),
    );
    callbacks.shift()!();
    await vi.waitFor(async () => {
      expect((await service.getTask(taskId, owner))?.status).toBe("completed");
    });

    // 另一个实例没有本地内存记录，只能从 Redis 读取
    const otherReplica = new LogCleanupTaskService(redis as any, () => {});
    const fromRedis = await otherReplica.getTask(taskId, owner);
    expect(fromRedis).toMatchObject({
      taskId,
      domain: "login",
      status: "completed",
      deleted: 3,
      truncated: true,
      conflicted: true,
    });
    expect(fromRedis).not.toHaveProperty("userId");
    // 非发起人的普通用户不可见，管理员可见
    expect(await otherReplica.getTask(taskId, otherUser)).toBeNull();
    expect(await otherReplica.getTask(taskId, admin)).toMatchObject({ taskId });
  });

  it("Redis 故障时降级为内存状态，入队与执行不受影响", async () => {
    redis.set.mockRejectedValue(new Error("redis down"));
    redis.get.mockRejectedValue(new Error("redis down"));
    const execute = vi.fn(async () => ({
      deleted: 4,
      inserted: 4,
      truncated: false,
      conflicted: false,
    }));

    const { taskId } = await service.enqueue(inputWith(execute));
    callbacks.shift()!();
    await vi.waitFor(async () => {
      expect((await service.getTask(taskId, owner))?.status).toBe("completed");
    });
    expect(await service.getTask(taskId, owner)).toMatchObject({
      status: "completed",
      deleted: 4,
    });
    // 其他副本在 Redis 不可用时查不到该任务
    const otherReplica = new LogCleanupTaskService(redis as any, () => {});
    expect(await otherReplica.getTask(taskId, owner)).toBeNull();
  });

  it("不存在的任务或 Redis 中的脏数据应返回 null", async () => {
    expect(await service.getTask("missing", owner)).toBeNull();

    const key = `${LogCleanupTaskService.TASK_KEY_PREFIX}bad-json`;
    redis.store.set(key, "{not-json");
    expect(await service.getTask("bad-json", owner)).toBeNull();

    const incompleteKey = `${LogCleanupTaskService.TASK_KEY_PREFIX}missing-owner`;
    redis.store.set(incompleteKey, JSON.stringify({ taskId: "missing-owner" }));
    expect(await service.getTask("missing-owner", owner)).toBeNull();
  });

  it("应用关闭后不再启动尚未执行的排队任务", async () => {
    const execute = vi.fn(async () => ({
      deleted: 1,
      inserted: 1,
      truncated: false,
      conflicted: false,
    }));
    const { taskId } = await service.enqueue(inputWith(execute));

    service.onModuleDestroy();
    callbacks.shift()!();

    expect(execute).not.toHaveBeenCalled();
    await vi.waitFor(async () => {
      expect((await service.getTask(taskId, owner))?.status).toBe("failed");
    });
    expect((await service.getTask(taskId, owner))?.error).toContain(
      "应用正在关闭",
    );
  });

  it("并发进度更新应串行写入，较慢的旧快照不能覆盖新状态", async () => {
    const deferred = createDeferred<LogCleanupTaskExecutionResult>();
    let report!: (progress: LogCleanupTaskProgress) => void;
    const writes: Array<{ key: string; value: string; delayMs: number }> = [];
    redis.set.mockImplementation(async (key: string, value: string) => {
      // 越早的快照写入越慢，模拟网络乱序压力
      const delayMs = writes.length === 0 ? 30 : 0;
      writes.push({ key, value, delayMs });
      if (delayMs > 0)
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      redis.store.set(key, value);
    });

    const { taskId } = await service.enqueue(
      inputWith(async (onProgress) => {
        report = onProgress;
        return deferred.promise;
      }),
    );
    callbacks.shift()!();
    report({ deleted: 1, inserted: 1, batch: 1 });
    deferred.resolve({
      deleted: 1,
      inserted: 1,
      truncated: false,
      conflicted: false,
    });
    await flush();

    const key = `${LogCleanupTaskService.TASK_KEY_PREFIX}${taskId}`;
    await vi.waitFor(() => {
      expect(JSON.parse(redis.store.get(key)!).status).toBe("completed");
    });
    expect(JSON.parse(redis.store.get(key)!).deleted).toBe(1);
  });
});

/**
 * @file 操作日志投递器单元测试
 *
 * 覆盖：成功写入、失败重试、重试耗尽转死信、死信失败计为丢失、
 * 有界队列丢弃、关闭时排空。
 */

import type { OperationLogPayload } from "../../interfaces/operation-log-writer";
import {
  OperationLogDispatcher,
  type OperationLogStats,
} from "../operation-log-dispatcher";

/** 一条最小可用的日志 payload */
const payload: OperationLogPayload = {
  businessType: 1,
  requestMethod: 1,
  requestModule: "测试",
  requestUrl: "/test",
  calledMethod: "testMethod",
  operatorType: 1,
  userId: 1n,
  username: "admin",
  operatorIp: "127.0.0.1",
  operatorLocation: "",
  deptId: 10n,
  deptName: "测试部门",
  operationParam: "{}",
  operationResult: "{}",
  status: 1,
  errorStack: "",
  costTime: 5,
  operationTime: new Date("2026-01-01T00:00:00Z"),
};

function createStats(): OperationLogStats {
  return { written: 0, retries: 0, deadLettered: 0, lost: 0, pending: 0 };
}

/** 可控的挂起 Promise */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type MockWriter = ReturnType<typeof createMockWriter>;

function createMockWriter() {
  return {
    write: vi
      .fn<(data: OperationLogPayload) => Promise<void>>()
      .mockResolvedValue(undefined),
    writeDeadLetter: vi
      .fn<
        (
          data: OperationLogPayload,
          error: string,
          attempts: number,
        ) => Promise<void>
      >()
      .mockResolvedValue(undefined),
    getDeptName: vi
      .fn<(deptId: string) => Promise<string>>()
      .mockResolvedValue(""),
  };
}

function createWriter(overrides: Partial<MockWriter> = {}): MockWriter {
  return { ...createMockWriter(), ...overrides };
}

describe("OperationLogDispatcher", () => {
  it("写入成功时只调用一次，不计重试", async () => {
    const writer = createWriter();
    const sleep = vi.fn().mockResolvedValue(undefined);
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, { sleep, stats });

    dispatcher.enqueue(payload);
    expect(dispatcher.pendingCount).toBe(1);
    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(writer.write).toHaveBeenCalledWith(payload);
    expect(writer.writeDeadLetter).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    expect(stats).toMatchObject({
      written: 1,
      retries: 0,
      deadLettered: 0,
      lost: 0,
      pending: 0,
    });
    expect(dispatcher.pendingCount).toBe(0);
  });

  it("未注入 sleep 时使用真实的定时等待", async () => {
    const writer = createWriter();
    writer.write
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce(undefined);
    const dispatcher = new OperationLogDispatcher(writer, {
      baseDelayMs: 1,
      random: () => 0,
      stats: createStats(),
    });

    dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(2);
  });

  it("失败后按指数退避重试，成功即停止", async () => {
    const writer = createWriter();
    writer.write
      .mockRejectedValueOnce(new Error("deadlock"))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(undefined);
    const sleeps: number[] = [];
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, {
      baseDelayMs: 100,
      random: () => 0,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      stats,
    });

    dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(3);
    // random=0 时退避取区间下限：100/2、200/2
    expect(sleeps).toEqual([50, 100]);
    expect(writer.writeDeadLetter).not.toHaveBeenCalled();
    expect(stats).toMatchObject({ written: 1, retries: 2, deadLettered: 0 });
  });

  it("重试耗尽后写入死信表，并记录尝试次数与错误", async () => {
    const writer = createWriter({
      write: vi.fn().mockRejectedValue(new Error("db down")),
    });
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, {
      maxAttempts: 3,
      sleep: () => Promise.resolve(),
      stats,
    });

    dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(3);
    expect(writer.writeDeadLetter).toHaveBeenCalledWith(payload, "db down", 3);
    expect(stats).toMatchObject({
      written: 0,
      retries: 2,
      deadLettered: 1,
      lost: 0,
      pending: 0,
    });
  });

  it("死信也写入失败时计为彻底丢失", async () => {
    const writer = createWriter({
      write: vi.fn().mockRejectedValue(new Error("db down")),
      writeDeadLetter: vi.fn().mockRejectedValue(new Error("still down")),
    });
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, {
      maxAttempts: 2,
      sleep: () => Promise.resolve(),
      stats,
    });

    dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(stats).toMatchObject({ deadLettered: 0, lost: 1, pending: 0 });
  });

  it("队列满时丢弃新记录并计入 lost，不无限堆积", async () => {
    let release: (() => void) | undefined;
    const writer = createWriter({
      write: vi.fn().mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      ),
    });
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, {
      maxPending: 1,
      stats,
    });

    dispatcher.enqueue(payload);
    dispatcher.enqueue(payload);

    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({ lost: 1, pending: 1 });

    release?.();
    await dispatcher.drain();
    expect(stats.pending).toBe(0);
  });

  it("drain 会等待重试完成后再返回", async () => {
    const writer = createWriter();
    writer.write
      .mockRejectedValueOnce(new Error("temporary"))
      .mockResolvedValueOnce(undefined);
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, {
      sleep: () => Promise.resolve(),
      stats,
    });

    dispatcher.enqueue(payload);
    expect(stats.pending).toBe(1);

    await dispatcher.drain();

    expect(stats).toMatchObject({ written: 1, pending: 0 });
  });

  it("drain 超时后停止等待，避免拖死关闭流程", async () => {
    const gate = deferred();
    const writer = createWriter({
      write: vi
        .fn<(data: OperationLogPayload) => Promise<void>>()
        .mockReturnValue(gate.promise),
    });
    const dispatcher = new OperationLogDispatcher(writer, {
      stats: createStats(),
    });

    dispatcher.enqueue(payload);
    const startedAt = Date.now();
    await dispatcher.drain(1);

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(dispatcher.pendingCount).toBe(1);

    gate.resolve();
    await dispatcher.drain();
    expect(dispatcher.pendingCount).toBe(0);
  });

  it("退避等待不超过配置上限", async () => {
    const writer = createWriter({
      write: vi.fn().mockRejectedValue(new Error("db down")),
    });
    const sleeps: number[] = [];
    const dispatcher = new OperationLogDispatcher(writer, {
      maxAttempts: 3,
      baseDelayMs: 1_000,
      maxDelayMs: 1_000,
      random: () => 0.999,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      stats: createStats(),
    });

    dispatcher.enqueue(payload);
    await dispatcher.drain();

    // 指数退避被 maxDelayMs 截断：两次等待都落在 [上限/2, 上限]
    expect(sleeps).toHaveLength(2);
    for (const ms of sleeps) {
      expect(ms).toBeGreaterThanOrEqual(500);
      expect(ms).toBeLessThanOrEqual(1_000);
    }
  });
});

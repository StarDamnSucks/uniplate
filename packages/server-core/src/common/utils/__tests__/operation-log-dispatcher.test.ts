/**
 * @file 操作日志投递器单元测试
 *
 * 覆盖：成功写入、失败重试、重试耗尽转死信、死信失败计为丢失、
 * 有界队列丢弃、关闭时排空。
 */

import type { OperationLogPayload } from "../../interfaces/operation-log-writer";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OperationLogDispatcher,
  type OperationLogStats,
} from "../operation-log-dispatcher";
import { FileOperationLogSpool, type OperationLogSpool } from "../operation-log-spool";

/** 一条最小可用的日志 payload */
const payload: OperationLogPayload = {
  deliveryKey: "test-delivery-key",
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
  return {
    written: 0,
    retries: 0,
    deadLettered: 0,
    lost: 0,
    pending: 0,
    spooled: 0,
    replayed: 0,
    spoolFailures: 0,
    spoolPending: 0,
  };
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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
    void dispatcher.enqueue(payload);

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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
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

    void dispatcher.enqueue(payload);
    await dispatcher.drain();

    // 指数退避被 maxDelayMs 截断：两次等待都落在 [上限/2, 上限]
    expect(sleeps).toHaveLength(2);
    for (const ms of sleeps) {
      expect(ms).toBeGreaterThanOrEqual(500);
      expect(ms).toBeLessThanOrEqual(1_000);
    }
  });
});

describe("OperationLogDispatcher 本地持久化 spool", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "operation-log-dispatcher-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("开启 spool 时应先落盘再写库，写库成功后清理 spool", async () => {
    let hadSpoolFileWhenWriteCalled = false;
    const writer = createWriter();
    writer.write.mockImplementation(async () => {
      const names = await readdir(dir);
      hadSpoolFileWhenWriteCalled = names.some((name) =>
        name.endsWith(".json"),
      );
    });
    const stats = createStats();
    const spool = new FileOperationLogSpool(dir);
    const dispatcher = new OperationLogDispatcher(writer, { spool, stats });

    await dispatcher.enqueue(payload);

    // enqueue 返回时记录已落盘并已发起写库，尚未确认完成
    expect(stats).toMatchObject({ spooled: 1, spoolPending: 1, written: 0 });

    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(hadSpoolFileWhenWriteCalled).toBe(true);
    expect(await spool.list()).toEqual([]);
    expect(stats).toMatchObject({
      written: 1,
      spooled: 1,
      replayed: 0,
      spoolFailures: 0,
      spoolPending: 0,
      lost: 0,
    });
  });

  it("进程崩溃后重启应重放 spool 中的记录，并保留 BigInt 与 Date", async () => {
    const durablePayload: OperationLogPayload = {
      ...payload,
      userId: 9007199254740993n,
      deptId: 42n,
      operationTime: new Date("2026-03-04T05:06:07.000Z"),
    };
    const hungWriter = createWriter({
      write: vi
        .fn<(data: OperationLogPayload) => Promise<void>>()
        .mockReturnValue(new Promise<void>(() => {})),
    });
    const first = new OperationLogDispatcher(hungWriter, {
      spool: new FileOperationLogSpool(dir),
      stats: createStats(),
    });

    await first.enqueue(durablePayload);
    await vi.waitFor(() => expect(hungWriter.write).toHaveBeenCalledTimes(1));
    // 写入在线表时进程被 SIGKILL：旧 Promise 永不 settle，spool 文件仍在磁盘
    expect(await new FileOperationLogSpool(dir).list()).toHaveLength(1);
    expect(first.pendingCount).toBe(1);

    const secondWriter = createWriter();
    const secondStats = createStats();
    const second = new OperationLogDispatcher(secondWriter, {
      spool: new FileOperationLogSpool(dir),
      stats: secondStats,
    });

    await second.replay();
    await second.replay();
    await second.drain();

    expect(secondWriter.write).toHaveBeenCalledTimes(1);
    expect(secondWriter.write).toHaveBeenCalledWith(durablePayload);
    // 上方已断言 write 被调用一次
    const delivered = secondWriter.write.mock.calls[0]![0];
    expect(delivered.userId).toBe(9007199254740993n);
    expect(delivered.deptId).toBe(42n);
    expect(delivered.operationTime).toBeInstanceOf(Date);
    expect(delivered.operationTime).toEqual(new Date("2026-03-04T05:06:07.000Z"));
    expect(await new FileOperationLogSpool(dir).list()).toEqual([]);
    expect(secondStats).toMatchObject({
      replayed: 1,
      written: 1,
      spoolPending: 0,
      lost: 0,
    });
  });

  it("在线表与死信都失败时应保留 spool 且不计丢失，恢复后可重放", async () => {
    const writer = createWriter({
      write: vi.fn().mockRejectedValue(new Error("db down")),
      writeDeadLetter: vi.fn().mockRejectedValue(new Error("still down")),
    });
    const stats = createStats();
    const spool = new FileOperationLogSpool(dir);
    const dispatcher = new OperationLogDispatcher(writer, {
      spool,
      stats,
      maxAttempts: 1,
      sleep: () => Promise.resolve(),
    });

    await dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(writer.writeDeadLetter).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({
      written: 0,
      deadLettered: 0,
      lost: 0,
      spoolPending: 1,
    });
    expect((await spool.list()).map((entry) => entry.data)).toEqual([payload]);

    const recoveredWriter = createWriter();
    const recoveredStats = createStats();
    const recovered = new OperationLogDispatcher(recoveredWriter, {
      spool: new FileOperationLogSpool(dir),
      stats: recoveredStats,
      sleep: () => Promise.resolve(),
    });
    await recovered.drain();

    expect(recoveredWriter.write).toHaveBeenCalledWith(payload);
    expect(await spool.list()).toEqual([]);
    expect(recoveredStats).toMatchObject({
      replayed: 1,
      written: 1,
      spoolPending: 0,
      lost: 0,
    });
  });

  it("spool 落盘失败时应降级为内存投递并记入 spoolFailures", async () => {
    const spool: OperationLogSpool = {
      append: vi.fn().mockRejectedValue(new Error("disk full")),
      list: vi.fn().mockResolvedValue([]),
      remove: vi.fn().mockResolvedValue(undefined),
    };
    const writer = createWriter();
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, { spool, stats });

    await dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(spool.remove).not.toHaveBeenCalled();
    expect(stats).toMatchObject({
      written: 1,
      spooled: 0,
      spoolFailures: 1,
      spoolPending: 0,
      lost: 0,
    });
  });

  it("写库成功但清理 spool 失败时不计丢失，并保留待清理记录", async () => {
    const spool: OperationLogSpool = {
      append: vi.fn().mockResolvedValue("0000000000000001-00000001-1-abc.json"),
      list: vi.fn().mockResolvedValue([]),
      remove: vi.fn().mockRejectedValue(new Error("EACCES")),
    };
    const writer = createWriter();
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, { spool, stats });

    await dispatcher.enqueue(payload);
    await dispatcher.drain();

    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(spool.remove).toHaveBeenCalledWith("0000000000000001-00000001-1-abc.json");
    expect(stats).toMatchObject({
      written: 1,
      spooled: 1,
      spoolPending: 1,
      lost: 0,
    });
  });

  it("队列满时已落盘的记录应留在 spool 等待重启重放，不计丢失", async () => {
    const gate = deferred();
    const writer = createWriter({
      write: vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(undefined),
    });
    const stats = createStats();
    const spool = new FileOperationLogSpool(dir);
    const dispatcher = new OperationLogDispatcher(writer, {
      spool,
      stats,
      maxPending: 1,
      sleep: () => Promise.resolve(),
    });
    const first = { ...payload, username: "first" };
    const second = { ...payload, username: "second" };

    await dispatcher.enqueue(first);
    await dispatcher.enqueue(second);

    expect(dispatcher.pendingCount).toBe(1);
    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({ lost: 0, deadLettered: 0, spoolPending: 2 });
    expect((await spool.list()).map((entry) => entry.data.username)).toEqual([
      "first",
      "second",
    ]);

    gate.resolve();
    await dispatcher.drain();

    expect((await spool.list()).map((entry) => entry.data.username)).toEqual([
      "second",
    ]);
    expect(stats).toMatchObject({ written: 1, lost: 0, spoolPending: 1 });
  });

  it("drain 应等待仍在落盘的 enqueue 完成后再排空", async () => {
    let resolveAppend!: (id: string) => void;
    const appendGate = new Promise<string>((resolve) => {
      resolveAppend = resolve;
    });
    const spool: OperationLogSpool = {
      append: vi.fn(() => appendGate),
      list: vi.fn().mockResolvedValue([]),
      remove: vi.fn().mockResolvedValue(undefined),
    };
    const writer = createWriter();
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, { spool, stats });

    const enqueuePromise = dispatcher.enqueue(payload);
    let drained = false;
    const drainPromise = dispatcher.drain().then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(drained).toBe(false);
    expect(writer.write).not.toHaveBeenCalled();
    expect(dispatcher.pendingCount).toBe(1);

    resolveAppend("0000000000000001-00000001-1-abc.json");
    await enqueuePromise;
    await drainPromise;

    expect(drained).toBe(true);
    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({
      written: 1,
      spooled: 1,
      spoolPending: 0,
    });
  });

  it("启动读取 spool 失败时只计数并记录错误，不影响后续投递", async () => {
    const spool: OperationLogSpool = {
      append: vi.fn().mockResolvedValue("0000000000000001-00000001-1-abc.json"),
      list: vi.fn().mockRejectedValue(new Error("EIO")),
      remove: vi.fn().mockResolvedValue(undefined),
    };
    const writer = createWriter();
    const stats = createStats();
    const dispatcher = new OperationLogDispatcher(writer, { spool, stats });

    await dispatcher.drain();
    expect(stats.spoolFailures).toBe(1);
    expect(writer.write).not.toHaveBeenCalled();

    await dispatcher.enqueue(payload);
    await dispatcher.drain();
    expect(writer.write).toHaveBeenCalledTimes(1);
    expect(stats).toMatchObject({ written: 1, lost: 0 });
  });
});

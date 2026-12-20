/**
 * @file 健康检查服务测试
 *
 * 覆盖依赖探测、结果缓存、单依赖超时与关闭期就绪语义：
 * - DB/Redis 状态映射与失败组件汇总
 * - 成功结果缓存 1 秒、失败结果缓存 5 秒
 * - 每个依赖独立 1.5 秒超时，且数据库与 Redis 并行探测
 * - 进入优雅关闭后立即返回未就绪且不再访问依赖
 * - 故障期间 60 秒内只记录一次警告
 */

import { Logger } from "@nestjs/common";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { HealthService } from "@/health.service";

/** 永不返回的 Promise，用于模拟挂起的依赖 */
function never<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/** 构造注入了可控依赖 mock 的服务实例 */
function createService(
  options: {
    queryRaw?: () => Promise<unknown>;
    ping?: () => Promise<unknown>;
  } = {},
) {
  const queryRaw = vi.fn(
    options.queryRaw ?? (() => Promise.resolve([{ "?column?": 1 }])),
  );
  const ping = vi.fn(options.ping ?? (() => Promise.resolve("PONG")));
  const service = new HealthService(
    { $queryRaw: queryRaw } as unknown as PrismaService,
    { getClient: () => ({ ping }) } as unknown as RedisService,
  );
  return { service, queryRaw, ping };
}

describe("健康检查服务 (HealthService)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("依赖全部可用时 ready=true 且各组件为 connected", async () => {
    const { service } = createService();

    await expect(service.checkReadiness()).resolves.toEqual({
      ready: true,
      checks: { database: "connected", redis: "connected" },
      failed: [],
      draining: false,
    });
  });

  it("数据库不可用时 ready=false 并汇总失败组件", async () => {
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const { service } = createService({
      queryRaw: () => Promise.reject(new Error("db down")),
    });

    await expect(service.checkReadiness()).resolves.toEqual({
      ready: false,
      checks: { database: "disconnected", redis: "connected" },
      failed: ["database"],
      draining: false,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("database"));
  });

  it("Redis 不可用时 ready=false 并汇总失败组件", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const { service } = createService({
      ping: () => Promise.reject(new Error("redis down")),
    });

    await expect(service.checkReadiness()).resolves.toEqual({
      ready: false,
      checks: { database: "connected", redis: "disconnected" },
      failed: ["redis"],
      draining: false,
    });
  });

  it("1 秒内的成功结果直接复用，不重复访问依赖", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const { service, queryRaw, ping } = createService();

    await service.checkReadiness();
    await service.checkReadiness();
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    await service.checkReadiness();
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("失败结果短缓存 5 秒，期间不访问依赖，过期后重新探测", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    let fail = true;
    const { service, queryRaw, ping } = createService({
      queryRaw: () =>
        fail ? Promise.reject(new Error("db down")) : Promise.resolve([]),
    });

    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: false,
      failed: ["database"],
    });

    fail = false;
    // 5 秒内命中失败缓存：仍返回未就绪，且不重复探测依赖
    await expect(service.checkReadiness()).resolves.toEqual({
      ready: false,
      checks: { database: "disconnected", redis: "connected" },
      failed: ["database"],
      draining: false,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(4_999);
    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: false,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    // 缓存过期后重新探测，依赖已恢复则立即返回 ready
    vi.advanceTimersByTime(1);
    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: true,
      failed: [],
    });
    expect(queryRaw).toHaveBeenCalledTimes(2);
    expect(ping).toHaveBeenCalledTimes(2);
  });

  it("数据库检查超过 1.5 秒未返回时按超时判为不可用", async () => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const { service, queryRaw, ping } = createService({
      queryRaw: () => never(),
    });

    const pending = service.checkReadiness();
    // 数据库与 Redis 并行探测，挂起的数据库不应阻塞 Redis 探测启动
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(ping).toHaveBeenCalledTimes(1);

    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({
      ready: false,
      checks: { database: "disconnected", redis: "connected" },
      failed: ["database"],
      draining: false,
    });
  });

  it("Redis 检查超过 1.5 秒未返回时按超时判为不可用", async () => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const { service, ping } = createService({
      ping: () => never(),
    });

    const pending = service.checkReadiness();
    await vi.advanceTimersByTimeAsync(1_500);

    await expect(pending).resolves.toEqual({
      ready: false,
      checks: { database: "connected", redis: "disconnected" },
      failed: ["redis"],
      draining: false,
    });
    expect(ping).toHaveBeenCalledTimes(1);
  });

  it("两个依赖同时挂起时在单个超时窗口内并行返回", async () => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const { service } = createService({
      queryRaw: () => never(),
      ping: () => never(),
    });

    const pending = service.checkReadiness();
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(1_499);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toEqual({
      ready: false,
      checks: { database: "disconnected", redis: "disconnected" },
      failed: ["database", "redis"],
      draining: false,
    });
  });

  it("进入优雅关闭后立即返回未就绪且不再探测依赖", async () => {
    const { service, queryRaw, ping } = createService();
    // 先产生成功缓存，确认关闭状态不会被成功缓存掩盖
    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: true,
    });
    queryRaw.mockClear();
    ping.mockClear();

    service.beforeApplicationShutdown("SIGTERM");

    await expect(service.checkReadiness()).resolves.toEqual({
      ready: false,
      checks: { database: "connected", redis: "connected" },
      failed: [],
      draining: true,
    });
    expect(queryRaw).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
  });

  it("未探测过依赖时进入优雅关闭也直接返回未就绪", async () => {
    const { service, queryRaw, ping } = createService();

    service.beforeApplicationShutdown("SIGTERM");

    await expect(service.checkReadiness()).resolves.toEqual({
      ready: false,
      checks: { database: "connected", redis: "connected" },
      failed: [],
      draining: true,
    });
    expect(queryRaw).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
  });

  it("探测进行中进入优雅关闭时不写入成功缓存", async () => {
    let resolveDb!: (value: unknown) => void;
    const { service, queryRaw } = createService({
      queryRaw: () =>
        new Promise((resolve) => {
          resolveDb = resolve;
        }),
    });

    const pending = service.checkReadiness();
    service.beforeApplicationShutdown("SIGTERM");
    resolveDb([{ "?column?": 1 }]);

    await expect(pending).resolves.toEqual({
      ready: false,
      checks: { database: "connected", redis: "connected" },
      failed: [],
      draining: true,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);

    // 关闭状态持续生效，后续请求不会因成功结果被缓存而恢复 ready
    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: false,
      draining: true,
    });
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("故障期间 60 秒内只记录一次失败日志", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const { service } = createService({
      queryRaw: () => Promise.reject(new Error("db down")),
    });

    await service.checkReadiness();
    await service.checkReadiness();
    expect(warn).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60_000);
    await service.checkReadiness();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

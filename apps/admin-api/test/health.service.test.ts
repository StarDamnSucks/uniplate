/**
 * @file 健康检查服务测试
 *
 * 覆盖依赖探测、成功结果缓存与故障日志节流：
 * - DB/Redis 状态映射与失败组件汇总
 * - 1 秒内的成功结果复用，失败结果不缓存
 * - 故障期间 60 秒内只记录一次警告
 */

import { Logger } from "@nestjs/common";
import { PrismaService, RedisService } from "@uniplate/server-core";
import { HealthService } from "@/health.service";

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
    });
  });

  it("数据库不可用时 ready=false 并汇总失败组件", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const { service } = createService({
      queryRaw: () => Promise.reject(new Error("db down")),
    });

    await expect(service.checkReadiness()).resolves.toEqual({
      ready: false,
      checks: { database: "disconnected", redis: "connected" },
      failed: ["database"],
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

  it("失败结果不缓存，依赖恢复后立即返回 ready", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    let fail = true;
    const { service, queryRaw } = createService({
      queryRaw: () =>
        fail ? Promise.reject(new Error("db down")) : Promise.resolve([]),
    });

    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: false,
    });

    fail = false;
    await expect(service.checkReadiness()).resolves.toMatchObject({
      ready: true,
    });
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("故障期间 60 秒内只记录一次失败日志", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(0));
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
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

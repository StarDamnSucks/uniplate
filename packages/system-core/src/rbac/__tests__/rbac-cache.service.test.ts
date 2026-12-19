import { Logger } from "@nestjs/common";
import { CACHE_VERSION_TTL } from "@uniplate/contracts/server";
import { CACHE_TTL } from "@uniplate/server-core";

import {
  RBAC_CACHE_STATS,
  RbacCacheService,
} from "../rbac-cache.service";

describe("RbacCacheService", () => {
  let service: RbacCacheService;
  let mockRedis: any;
  let mockPrisma: any;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    mockPrisma = {
      sysUserRole: { findMany: vi.fn().mockResolvedValue([]) },
    };
    mockRedis = {
      get: vi.fn(),
      set: vi.fn(),
      del: vi.fn(),
      incr: vi.fn().mockResolvedValue(1),
      execBatch: vi.fn().mockResolvedValue(undefined),
      getClient: vi.fn().mockReturnValue({
        scanStream: vi.fn(() => (async function* () {})()),
        del: vi.fn(),
      }),
    };
    service = new RbacCacheService(mockRedis, mockPrisma);
  });

  afterEach(() => {
    // 取消故障恢复重试定时器，避免跨用例泄漏
    service.onModuleDestroy();
    vi.useRealTimers();
  });

  describe("invalidateDeptCaches", () => {
    it("应先递增部门版本号再删除树与扁平缓存", async () => {
      const calls: string[] = [];
      mockRedis.incr.mockImplementation(async (key: string) => {
        calls.push(`incr:${key}`);
        return 1;
      });
      mockRedis.del.mockImplementation(async (key: string) => {
        calls.push(`del:${key}`);
      });

      await service.invalidateDeptCaches();

      expect(calls[0]).toBe("incr:cache:depts:ver");
      expect(calls).toContain("del:cache:depts:tree");
      expect(calls).toContain("del:cache:depts:flat");
    });

    it("Redis 持续故障时合并告警，恢复后记录一条恢复日志", async () => {
      const warn = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      const log = vi
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => {});
      warn.mockClear();
      log.mockClear();

      const connectionError = () => {
        const error: NodeJS.ErrnoException = new Error(
          "connect ECONNREFUSED 127.0.0.1:6379",
        );
        error.code = "ECONNREFUSED";
        return error;
      };
      mockRedis.incr.mockRejectedValue(connectionError());
      mockRedis.del.mockRejectedValue(connectionError());

      for (let i = 0; i < 100; i++) {
        await service.invalidateDeptCaches();
      }

      expect(warn).toHaveBeenCalledTimes(1);

      // Redis 恢复：下一次成功操作应输出一条恢复日志
      mockRedis.incr.mockResolvedValue(1);
      mockRedis.del.mockResolvedValue(1);
      await service.invalidateDeptCaches();

      const recovered = log.mock.calls.filter(([message]) =>
        String(message).includes("Redis 连接已恢复"),
      );
      expect(recovered).toHaveLength(1);
    });
  });

  describe("clearUserPermissionCache", () => {
    it("应先递增版本号再删除缓存，避免并发回写旧权限", async () => {
      const calls: string[] = [];
      mockRedis.incr.mockImplementation(async (key: string) => {
        calls.push(`incr:${key}`);
        return 1;
      });
      mockRedis.del.mockImplementation(async (key: string) => {
        calls.push(`del:${key}`);
      });

      await service.clearUserPermissionCache("1");

      expect(calls[0]).toBe("incr:perm:ver:1");
      expect(calls).toContain("del:perm:user:1");
      expect(calls).toContain("del:cache:datascope:1");
    });

    it("版本号递增失败时仍应尝试删除缓存", async () => {
      mockRedis.incr.mockRejectedValue(new Error("Redis down"));

      await expect(service.clearUserPermissionCache("1")).resolves.not.toThrow();
      expect(mockRedis.del).toHaveBeenCalledWith("perm:user:1");
    });
  });

  describe("clearUserPermissionCaches", () => {
    it("应合并为单次 execBatch，全局数据范围版本只递增一次", async () => {
      mockRedis.execBatch.mockResolvedValue(undefined);

      await service.clearUserPermissionCaches(["1", "2", 2]);

      expect(mockRedis.execBatch).toHaveBeenCalledTimes(1);
      const commands = mockRedis.execBatch.mock.calls[0][0];
      const globalIncr = commands.filter(
        (c: any) => c.key === "cache:datascope:ver" && c.op === "incr",
      );
      expect(globalIncr).toHaveLength(1);
      expect(commands).toHaveLength(1 + 2 * 3);
      expect(commands).toEqual(
        expect.arrayContaining([
          { op: "incr", key: "perm:ver:1", ttl: CACHE_VERSION_TTL },
          { op: "del", key: "perm:user:1" },
          { op: "del", key: "cache:datascope:1" },
          { op: "incr", key: "perm:ver:2", ttl: CACHE_VERSION_TTL },
        ]),
      );
      // 逐用户方法不应被调用
      expect(mockRedis.incr).not.toHaveBeenCalled();
      expect(mockRedis.del).not.toHaveBeenCalled();
    });

    it("空列表应直接返回且不访问 Redis", async () => {
      await service.clearUserPermissionCaches([]);
      expect(mockRedis.execBatch).not.toHaveBeenCalled();
    });

    it("批量失败时应降级为清全部权限缓存", async () => {
      mockRedis.execBatch.mockRejectedValue(new Error("Redis down"));
      const spy = vi
        .spyOn(service, "clearAllPermissionCache")
        .mockResolvedValue(undefined);

      await expect(
        service.clearUserPermissionCaches(["1"]),
      ).resolves.not.toThrow();
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });

  describe("clearAllPermissionCache", () => {
    it("应递增全局权限版本，避免旧版本权限回写", async () => {
      const patterns: string[] = [];
      const client = {
        scanStream: vi.fn(({ match }: { match: string }) => {
          patterns.push(match);
          return (async function* () {
            // 无匹配 key
          })();
        }),
        del: vi.fn().mockResolvedValue(0),
      };
      mockRedis.getClient.mockReturnValue(client);

      await service.clearAllPermissionCache();

      expect(mockRedis.incr).toHaveBeenCalledWith(
        "cache:datascope:ver",
        CACHE_VERSION_TTL,
      );
      // 全局版本键必须递增（而不是删除/只扫已存在的 per-user 版本键），
      // 否则从未单独失效过的用户会把旧权限集回写
      expect(mockRedis.incr).toHaveBeenCalledWith(
        "perm:ver:global",
        CACHE_VERSION_TTL,
      );
      // 版本推进成功后不再 SCAN：部门改名不再在请求路径放大成大量 Redis 往返
      expect(patterns).toEqual([]);
      expect(client.del).not.toHaveBeenCalled();
    });

    it("版本号推进失败时应退回 SCAN 清理", async () => {
      const patterns: string[] = [];
      const client = {
        scanStream: vi.fn(({ match }: { match: string }) => {
          patterns.push(match);
          return (async function* () {
            yield ["perm:user:1", "perm:user:1:lock"];
          })();
        }),
        del: vi.fn().mockResolvedValue(1),
      };
      mockRedis.getClient.mockReturnValue(client);
      mockRedis.incr.mockRejectedValue(new Error("redis down"));

      await service.clearAllPermissionCache();

      expect(patterns).toContain("perm:user:*");
      expect(patterns).toContain("cache:datascope:[0-9]*");
      expect(client.del).toHaveBeenCalledWith("perm:user:1");
      // 锁 key 不能删：并发回填仍需互斥
      expect(client.del).not.toHaveBeenCalledWith("perm:user:1:lock");
    });

    it("Redis 恢复后应主动递增全局版本，缩短旧权限存活窗口", async () => {
      vi.useFakeTimers();
      mockRedis.incr.mockRejectedValue(new Error("redis down"));

      await service.clearAllPermissionCache();
      expect(mockRedis.incr).toHaveBeenCalledTimes(2);

      mockRedis.incr.mockReset();
      mockRedis.incr.mockResolvedValue(1);
      await vi.advanceTimersByTimeAsync(15_000);

      expect(mockRedis.incr).toHaveBeenCalledWith(
        "cache:datascope:ver",
        CACHE_VERSION_TTL,
      );
      expect(mockRedis.incr).toHaveBeenCalledWith(
        "perm:ver:global",
        CACHE_VERSION_TTL,
      );
    });
  });

describe("invalidateMenuCaches", () => {
  it("应先递增菜单版本再删除树与全量缓存", async () => {
    const calls: string[] = [];
    mockRedis.incr.mockImplementation(async (key: string, ttl: number) => {
      calls.push(`incr:${key}:${ttl}`);
      return 1;
    });
    mockRedis.del.mockImplementation(async (key: string) => {
      calls.push(`del:${key}`);
    });

    await service.invalidateMenuCaches();

    expect(calls[0]).toBe(
      `incr:cache:menus:ver:${CACHE_VERSION_TTL}`,
    );
    expect(calls).toContain("del:cache:menus:tree");
    expect(calls).toContain("del:cache:menus:all");
  });

  it("版本递增失败时仍删除缓存", async () => {
    mockRedis.incr.mockRejectedValue(new Error("redis down"));
    await service.invalidateMenuCaches();
    expect(mockRedis.del).toHaveBeenCalledWith("cache:menus:tree");
    expect(mockRedis.del).toHaveBeenCalledWith("cache:menus:all");
  });
});

describe("用户状态缓存", () => {
  it("单用户：先递增版本再删除状态键", async () => {
    const calls: string[] = [];
    mockRedis.incr.mockImplementation(async (key: string, ttl: number) => {
      calls.push(`incr:${key}:${ttl}`);
      return 1;
    });
    mockRedis.del.mockImplementation(async (key: string) => {
      calls.push(`del:${key}`);
    });

    await service.clearUserStatusCache("1");

    expect(calls).toEqual([
      `incr:cache:user:status:ver:1:${CACHE_VERSION_TTL}`,
      "del:cache:user:status:1",
    ]);
  });

  it("批量：去重后单次 execBatch，2N 条命令", async () => {
    await service.clearUserStatusCaches(["1", "2", 2]);
    expect(mockRedis.execBatch).toHaveBeenCalledTimes(1);
    const commands = mockRedis.execBatch.mock.calls[0][0];
    expect(commands).toHaveLength(4);
    expect(commands).toEqual(
      expect.arrayContaining([
        {
          op: "incr",
          key: "cache:user:status:ver:1",
          ttl: CACHE_VERSION_TTL,
        },
        { op: "del", key: "cache:user:status:1" },
      ]),
    );
  });

  it("批量失败时逐用户重试", async () => {
    mockRedis.execBatch.mockRejectedValue(new Error("redis down"));
    const spy = vi
      .spyOn(service, "clearUserStatusCache")
      .mockResolvedValue(undefined);

    await service.clearUserStatusCaches(["1", "2"]);

    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("版本 TTL 必须长于所有缓存 TTL", () => {
    expect(CACHE_VERSION_TTL).toBeGreaterThan(
      Math.max(...Object.values(CACHE_TTL)),
    );
  });
});

describe("invalidateFor", () => {
  it("role：数据权限变更时清理该角色关联用户的权限缓存", async () => {
    mockPrisma.sysUserRole.findMany.mockResolvedValue([
      { userId: 1n },
      { userId: 2n },
    ]);
    const spy = vi
      .spyOn(service, "clearUserPermissionCaches")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "role",
      id: 9n,
      fields: ["dataScope"],
    });

    expect(mockPrisma.sysUserRole.findMany).toHaveBeenCalledWith({
      where: { roleId: 9n },
      select: { userId: true },
    });
    expect(spy).toHaveBeenCalledWith(["1", "2"]);
  });

  it("role：无关字段不触发任何缓存清理", async () => {
    const spy = vi.spyOn(service, "clearUserPermissionCaches");

    await service.invalidateFor({
      entity: "role",
      id: 9n,
      fields: [],
    });

    expect(mockPrisma.sysUserRole.findMany).not.toHaveBeenCalled();
    expect(spy).not.toHaveBeenCalled();
  });

  it("role：查询关联用户失败时降级清全部权限缓存", async () => {
    mockPrisma.sysUserRole.findMany.mockRejectedValue(new Error("db down"));
    const spy = vi
      .spyOn(service, "clearAllPermissionCache")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "role",
      id: 9n,
      fields: ["menus"],
    });

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("dept：名称变更清部门树与名称键，但不递增全局权限版本", async () => {
    const deptSpy = vi
      .spyOn(service, "invalidateDeptCaches")
      .mockResolvedValue(undefined);
    const permSpy = vi
      .spyOn(service, "clearAllPermissionCache")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "dept",
      id: 10n,
      fields: ["name"],
    });

    expect(deptSpy).toHaveBeenCalledTimes(1);
    expect(mockRedis.del).toHaveBeenCalledWith("cache:dept:name:10");
    expect(permSpy).not.toHaveBeenCalled();
  });

  it("dept：结构或停用变更额外清全部权限缓存", async () => {
    vi.spyOn(service, "invalidateDeptCaches").mockResolvedValue(undefined);
    const permSpy = vi
      .spyOn(service, "clearAllPermissionCache")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "dept",
      id: 10n,
      fields: ["structure"],
    });

    expect(permSpy).toHaveBeenCalledTimes(1);
  });

  it("menu：permissions 隐含菜单树缓存并额外清权限", async () => {
    const menuSpy = vi
      .spyOn(service, "invalidateMenuCaches")
      .mockResolvedValue(undefined);
    const permSpy = vi
      .spyOn(service, "clearAllPermissionCache")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "menu",
      id: 3n,
      fields: ["permissions"],
    });

    expect(menuSpy).toHaveBeenCalledTimes(1);
    expect(permSpy).toHaveBeenCalledTimes(1);
  });

  it("user：批量状态与角色变更分别走批量缓存清理", async () => {
    const statusSpy = vi
      .spyOn(service, "clearUserStatusCaches")
      .mockResolvedValue(undefined);
    const permSpy = vi
      .spyOn(service, "clearUserPermissionCaches")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "user",
      ids: [1n, "2", "2"],
      fields: ["status", "permissions"],
    });

    expect(statusSpy).toHaveBeenCalledWith(["1", "2"]);
    expect(permSpy).toHaveBeenCalledWith(["1", "2"]);
  });

  it("user：空批量列表直接返回", async () => {
    const statusSpy = vi.spyOn(service, "clearUserStatusCaches");

    await service.invalidateFor({
      entity: "user",
      ids: [],
      fields: ["status"],
    });

    expect(statusSpy).not.toHaveBeenCalled();
  });

  it("role：depts 变更与 dataScope 一样清理关联用户缓存", async () => {
    mockPrisma.sysUserRole.findMany.mockResolvedValue([{ userId: 5n }]);
    const spy = vi
      .spyOn(service, "clearUserPermissionCaches")
      .mockResolvedValue(undefined);

    await service.invalidateFor({
      entity: "role",
      id: 2n,
      fields: ["depts"],
    });

    expect(spy).toHaveBeenCalledWith(["5"]);
  });

  it("dept：tree 只清部门树，不删名称键也不清权限", async () => {
    const deptSpy = vi
      .spyOn(service, "invalidateDeptCaches")
      .mockResolvedValue(undefined);
    const permSpy = vi.spyOn(service, "clearAllPermissionCache");

    await service.invalidateFor({ entity: "dept", fields: ["tree"] });

    expect(deptSpy).toHaveBeenCalledTimes(1);
    expect(mockRedis.del).not.toHaveBeenCalled();
    expect(permSpy).not.toHaveBeenCalled();
  });

  it("menu：tree 只清菜单树，不清权限", async () => {
    const menuSpy = vi
      .spyOn(service, "invalidateMenuCaches")
      .mockResolvedValue(undefined);
    const permSpy = vi.spyOn(service, "clearAllPermissionCache");

    await service.invalidateFor({ entity: "menu", fields: ["tree"] });

    expect(menuSpy).toHaveBeenCalledTimes(1);
    expect(permSpy).not.toHaveBeenCalled();
  });

  it("user：单 id 走单条命令，不触发批量 pipeline", async () => {
    const statusSpy = vi.spyOn(service, "clearUserStatusCache");
    const permSpy = vi.spyOn(service, "clearUserPermissionCache");
    const batchStatusSpy = vi.spyOn(service, "clearUserStatusCaches");
    const batchPermSpy = vi.spyOn(service, "clearUserPermissionCaches");

    await service.invalidateFor({
      entity: "user",
      id: 1n,
      fields: ["status", "permissions"],
    });

    expect(statusSpy).toHaveBeenCalledWith("1");
    expect(permSpy).toHaveBeenCalledWith("1");
    expect(batchStatusSpy).not.toHaveBeenCalled();
    expect(batchPermSpy).not.toHaveBeenCalled();
  });

  it("user：单条 Redis 故障只记日志，不向调用方抛出", async () => {
    mockRedis.incr.mockRejectedValue(new Error("redis down"));
    mockRedis.del.mockRejectedValue(new Error("redis down"));

    await expect(
      service.invalidateFor({
        entity: "user",
        id: 1n,
        fields: ["status", "permissions"],
      }),
    ).resolves.not.toThrow();
  });
});

describe("缓存失效失败后的补偿重试", () => {
  it("菜单版本递增失败后，Redis 恢复时补递增", async () => {
    vi.useFakeTimers();
    mockRedis.incr.mockRejectedValue(new Error("redis down"));

    await service.invalidateMenuCaches();
    expect(mockRedis.incr).toHaveBeenCalledWith(
      "cache:menus:ver",
      CACHE_VERSION_TTL,
    );

    mockRedis.incr.mockReset();
    mockRedis.incr.mockResolvedValue(1);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(mockRedis.incr).toHaveBeenCalledWith(
      "cache:menus:ver",
      CACHE_VERSION_TTL,
    );
  });

  it("部门版本递增失败后，Redis 恢复时补递增", async () => {
    vi.useFakeTimers();
    mockRedis.incr.mockRejectedValue(new Error("redis down"));

    await service.invalidateDeptCaches();

    mockRedis.incr.mockReset();
    mockRedis.incr.mockResolvedValue(1);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(mockRedis.incr).toHaveBeenCalledWith(
      "cache:depts:ver",
      CACHE_VERSION_TTL,
    );
  });

  it("权限补失效成功后，菜单的待补失效仍然保留", async () => {
    vi.useFakeTimers();
    mockRedis.incr.mockRejectedValue(new Error("redis down"));
    await service.invalidateMenuCaches();

    // Redis 恢复：权限失效当场成功，不应顺带清掉菜单的待补失效
    mockRedis.incr.mockReset();
    mockRedis.incr.mockResolvedValue(1);
    await service.clearAllPermissionCache();
    mockRedis.incr.mockClear();

    await vi.advanceTimersByTimeAsync(15_000);

    expect(mockRedis.incr).toHaveBeenCalledWith(
      "cache:menus:ver",
      CACHE_VERSION_TTL,
    );
  });

  it("树缓存删除失败时也登记补失效", async () => {
    vi.useFakeTimers();
    mockRedis.del.mockRejectedValue(new Error("redis down"));

    await service.invalidateMenuCaches();

    mockRedis.incr.mockClear();
    mockRedis.incr.mockResolvedValue(1);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(mockRedis.incr).toHaveBeenCalledWith(
      "cache:menus:ver",
      CACHE_VERSION_TTL,
    );
  });

  it("版本递增失败计入共享统计，供指标暴露", async () => {
    const previous = RBAC_CACHE_STATS.bumpFailures;
    mockRedis.incr.mockRejectedValue(new Error("redis down"));

    await service.invalidateMenuCaches();

    expect(RBAC_CACHE_STATS.bumpFailures).toBe(previous + 1);
  });

  it("补失效成功后停止重试", async () => {
    vi.useFakeTimers();
    mockRedis.incr.mockRejectedValue(new Error("redis down"));
    await service.invalidateMenuCaches();

    mockRedis.incr.mockReset();
    mockRedis.incr.mockResolvedValue(1);
    await vi.advanceTimersByTimeAsync(15_000);
    mockRedis.incr.mockClear();

    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(mockRedis.incr).not.toHaveBeenCalled();
  });
});
});

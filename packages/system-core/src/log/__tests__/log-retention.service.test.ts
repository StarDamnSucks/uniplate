import { Logger } from "@nestjs/common";
import { CronExpression } from "@nestjs/schedule";
import { REDIS_KEYS } from "@uniplate/contracts";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { LogRetentionService } from "../log-retention.service";
import { LOG_ARCHIVE_STATS } from "../log-retention.metrics";

type ArchiveResult = { deleted: number; inserted: number; conflicted?: number };
type PurgeResult = { deleted: number };

/** 归档查询 mock：按队列顺序返回结果，可注入 Error 模拟失败 */
function createPrisma() {
  const queue: Array<ArchiveResult | Error> = [];
  /** 归档表清理查询的结果队列（SQL 含 doomed 标记），允许注入非 Error 抛出值 */
  const purgeQueue: Array<
    PurgeResult | Error | string | number | boolean | object
  > = [];
  let pendingResult = false;
  const $queryRaw = vi.fn(async (...args: unknown[]) => {
    // 探测「是否仍有积压」的查询不消费队列，默认返回无积压
    const template = args[0] as string[] | { strings?: string[] } | undefined;
    const sql = Array.isArray(template)
      ? template.join(" ")
      : (template?.strings?.join(" ") ?? "");
    if (sql.includes("AS pending")) {
      return [{ pending: pendingResult }];
    }
    if (sql.includes("doomed")) {
      const next = purgeQueue.shift();
      if (
        next instanceof Error ||
        typeof next === "string" ||
        typeof next === "number" ||
        typeof next === "boolean" ||
        (typeof next === "object" && next !== null && !("deleted" in next))
      ) {
        // 故意保留原始抛出值（可能是字符串/数字），用于验证服务端 toError 归一
        throw next as Error;
      }
      return [{ deleted: (next as PurgeResult | undefined)?.deleted ?? 0 }];
    }

    const next = queue.shift();
    if (next instanceof Error) throw next;
    return [next ?? { deleted: 1, inserted: 1 }];
  });
  return {
    $queryRaw,
    queue,
    purgeQueue,
    setPending: (value: boolean) => {
      pendingResult = value;
    },
  };
}

/** Redis mock：记录归档冲突指标，调度状态按无历史/可抢占处理 */
function createRedis() {
  const incr = vi.fn().mockResolvedValue(1);
  const get = vi.fn().mockResolvedValue(null);
  const set = vi.fn().mockResolvedValue(undefined);
  return {
    getClient: () => ({
      incr,
      set: vi.fn().mockResolvedValue("OK"),
      eval: vi.fn().mockResolvedValue(1),
    }),
    get,
    set,
    incr,
  };
}

/** 带内存存储的 Redis mock：支持状态读写、SET NX EX 与比较删除 Lua */
function createStatefulRedis() {
  const store = new Map<string, string>();
  const client = {
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string, ...args: unknown[]) => {
      if (args.includes("NX") && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    }),
    eval: vi.fn(
      async (
        _script: string,
        _numKeys: number,
        key: string,
        token: string,
      ) => {
        if (store.get(key) === token) {
          store.delete(key);
          return 1;
        }
        return 0;
      },
    ),
    incr: vi.fn().mockResolvedValue(1),
  };
  return {
    store,
    client,
    get: vi.fn(async (key: string) => store.get(key) ?? null),
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    incr: vi.fn().mockResolvedValue(1),
    getClient: () => client,
  };
}

describe("LogRetentionService 归档", () => {
  let prisma: ReturnType<typeof createPrisma>;
  let redis: ReturnType<typeof createRedis>;
  let service: LogRetentionService;

  beforeEach(() => {
    prisma = createPrisma();
    redis = createRedis();
    service = new LogRetentionService(prisma as any, redis as any);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("应分批归档两类日志", async () => {
    prisma.queue.push({ deleted: 2, inserted: 2 }, { deleted: 1, inserted: 1 });

    const result = await service.cleanup(30);

    expect(result).toEqual({
      operationLogs: 2,
      loginLogs: 1,
      truncated: false,
      conflicted: false,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4);
    const firstArgs = prisma.$queryRaw.mock.calls[0] ?? [];
    // SQL 由 Prisma.sql 片段组合，参数位置不再是稳定契约；
    // 只断言截止时间与批大小确实被传入。
    expect(firstArgs.some((arg) => arg instanceof Date)).toBe(true);
    expect(firstArgs).toContain(5000);
  });

  it("归档冲突时仍按 deleted 继续", async () => {
    prisma.queue.push(
      { deleted: 2, inserted: 1 },
      { deleted: 0, inserted: 0 },
      { deleted: 0, inserted: 0 },
    );
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "2");

    const result = await service.cleanup(30);

    expect(result.operationLogs).toBe(2);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(5);
  });

  it("操作日志归档失败时仍执行登录日志并抛出首个错误", async () => {
    prisma.queue.push(new Error("operation archive failed"), {
      deleted: 1,
      inserted: 1,
    });

    await expect(service.cleanup(30)).rejects.toThrow(
      "operation archive failed",
    );
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it("登录日志归档失败时抛出登录日志错误", async () => {
    prisma.queue.push(
      { deleted: 1, inserted: 1 },
      new Error("login archive failed"),
    );

    await expect(service.cleanup(30)).rejects.toThrow("login archive failed");
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it("达到最大批次数后应停止并输出积压告警", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "2");
    vi.stubEnv("LOG_ARCHIVE_MAX_BATCHES", "2");
    prisma.queue.push(
      { deleted: 2, inserted: 2 },
      { deleted: 2, inserted: 2 },
      { deleted: 2, inserted: 2 },
      { deleted: 2, inserted: 2 },
    );
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});

    const result = await service.cleanup(30);

    expect(result).toEqual({
      operationLogs: 4,
      loginLogs: 4,
      truncated: true,
      conflicted: false,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("达到最大批次"));
  });

  it("非法批大小应由环境校验拒绝", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "0");

    await expect(service.cleanup(30)).rejects.toThrow(/LOG_ARCHIVE_BATCH_SIZE/);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("进度回调抛出异常时不应中断归档并继续上报后续批次", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "2");
    prisma.queue.push(
      { deleted: 2, inserted: 2 },
      { deleted: 1, inserted: 1 },
      { deleted: 1, inserted: 1 },
    );
    const events: Array<{
      domain: string;
      deleted: number;
      inserted: number;
      batch: number;
    }> = [];

    const result = await service.archiveBefore(new Date(), {
      onProgress: (progress) => {
        events.push(progress);
        if (events.length === 1) {
          throw new Error("progress callback failed");
        }
      },
    });

    expect(result).toEqual({
      operationLogs: 3,
      loginLogs: 1,
      truncated: false,
      conflicted: false,
    });
    expect(events).toEqual([
      { domain: "operation", deleted: 2, inserted: 2, batch: 1 },
      { domain: "operation", deleted: 3, inserted: 3, batch: 2 },
      { domain: "login", deleted: 1, inserted: 1, batch: 1 },
    ]);
  });

  it("保留天数非法时应拒绝执行", async () => {
    await expect(service.cleanup(0)).rejects.toThrow("retentionDays");
    await expect(service.cleanup(Number.NaN)).rejects.toThrow("retentionDays");
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("未配置保留天数时应按默认 180 天归档", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "");

    await service.handleCron();

    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it("显式设置 0 时定时任务应跳过", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "0");

    await service.handleCron();

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("配置保留天数后定时任务应执行归档", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "90");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "0");
    prisma.queue.push({ deleted: 0, inserted: 0 }, { deleted: 0, inserted: 0 });

    await service.handleCron();

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(4);
  });

  it("只归档指定域时应跳过另一类日志", async () => {
    prisma.queue.push({ deleted: 3, inserted: 3 });

    const result = await service.archiveBefore(new Date(), {
      domains: ["login"],
    });

    expect(result).toEqual({
      operationLogs: 0,
      loginLogs: 3,
      truncated: false,
      conflicted: false,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("只归档操作日志时不应触碰登录日志", async () => {
    prisma.queue.push({ deleted: 2, inserted: 2 });

    const result = await service.archiveBefore(new Date(), {
      domains: ["operation"],
    });

    expect(result).toEqual({
      operationLogs: 2,
      loginLogs: 0,
      truncated: false,
      conflicted: false,
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("主键冲突且内容不同时应告警并跳过，不删除在线行", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "10");
    prisma.queue.push(
      { deleted: 0, inserted: 0, conflicted: 1 },
      { deleted: 0, inserted: 0, conflicted: 0 },
    );
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});

    await service.cleanup(30);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("主键"));
  });

  it("存在主键冲突时结果应标记 conflicted，供调用方感知部分未完成", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "10");
    prisma.queue.push(
      { deleted: 0, inserted: 0, conflicted: 1 },
      { deleted: 0, inserted: 0, conflicted: 0 },
    );
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

    const result = await service.archiveBefore(new Date(), {
      domains: ["operation"],
    });

    expect(result.conflicted).toBe(true);
  });

  it("批次不足但探测到仍有积压时应标记 truncated 并告警", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "10");
    prisma.setPending(true);
    prisma.queue.push({ deleted: 2, inserted: 2 });
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});

    const result = await service.archiveBefore(new Date(), {
      domains: ["operation"],
    });

    expect(result.operationLogs).toBe(2);
    expect(result.truncated).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("仍有积压"));
  });

  describe("数据范围", () => {
    /**
     * 把 $queryRaw 的模板参数递归拼成 SQL 文本。
     *
     * 数据范围以 Prisma.Sql 片段插值传入，嵌套在参数里而不是外层模板
     * 字符串中，因此需要像 Prisma 的 sqltag 一样展开。
     */
    function sqlAt(index: number): string {
      const parts: string[] = [];
      const walk = (value: unknown): void => {
        if (Array.isArray(value)) {
          for (const item of value) walk(item);
          return;
        }
        if (value && typeof value === "object" && "strings" in value) {
          const fragment = value as { strings: string[]; values?: unknown[] };
          fragment.strings.forEach((chunk, i) => {
            parts.push(chunk);
            if (i < (fragment.values?.length ?? 0)) {
              walk(fragment.values![i]);
            }
          });
          return;
        }
        if (
          typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "bigint" ||
          typeof value === "boolean"
        ) {
          parts.push(String(value));
        }
      };
      walk(prisma.$queryRaw.mock.calls[index]);
      return parts.join(" ");
    }

    it("操作日志归档应带上部门范围", async () => {
      prisma.queue.push({ deleted: 1, inserted: 1 });

      await service.archiveBefore(new Date(), {
        domains: ["operation"],
        scope: { operation: { deptIds: [BigInt(10)] } },
      });

      expect(sqlAt(0)).toContain("o.dept_id IN");
      expect(sqlAt(0)).toContain("10");
    });

    it("空部门集合必须拒绝全部数据而不是退化为不限制", async () => {
      prisma.queue.push({ deleted: 0, inserted: 0 });

      await service.archiveBefore(new Date(), {
        domains: ["operation"],
        scope: { operation: { deptIds: [] } },
      });

      expect(sqlAt(0)).toContain("FALSE");
    });

    it("操作日志归档应按本人过滤", async () => {
      prisma.queue.push({ deleted: 1, inserted: 1 });

      await service.archiveBefore(new Date(), {
        domains: ["operation"],
        scope: { operation: { userId: BigInt(42) } },
      });

      expect(sqlAt(0)).toContain("o.user_id = ");
      expect(sqlAt(0)).toContain("42");
    });

    it("登录日志归档应按部门用户关联过滤，不拼接用户名 IN 列表", async () => {
      prisma.queue.push({ deleted: 1, inserted: 1 });

      await service.archiveBefore(new Date(), {
        domains: ["login"],
        scope: { login: { deptIds: [BigInt(10), BigInt(20)] } },
      });

      expect(sqlAt(0)).toContain("l.user_id IN");
      expect(sqlAt(0)).toContain("FROM sys_user u");
      expect(sqlAt(0)).toContain("u.deleted_at IS NULL");
      expect(sqlAt(0)).toContain("10");
      expect(sqlAt(0)).toContain("20");
      expect(sqlAt(0)).not.toContain("l.username IN");
    });

    it("仅本人登录日志归档应按单个用户名过滤", async () => {
      prisma.queue.push({ deleted: 1, inserted: 1 });

      await service.archiveBefore(new Date(), {
        domains: ["login"],
        scope: { login: { username: "alice" } },
      });

      expect(sqlAt(0)).toContain("l.username =");
      expect(sqlAt(0)).toContain("alice");
    });

    it("空部门集合应拒绝全部登录日志", async () => {
      prisma.queue.push({ deleted: 0, inserted: 0 });

      await service.archiveBefore(new Date(), {
        domains: ["login"],
        scope: { login: { deptIds: [] } },
      });

      expect(sqlAt(0)).toContain("FALSE");
    });
  });

  describe("archiveSingleLog", () => {
    it("归档成功时应返回 deleted", async () => {
      prisma.queue.push({ deleted: 1, online: 0, conflicted: 0 } as any);

      await expect(
        service.archiveSingleLog("operation", BigInt(1)),
      ).resolves.toBe("deleted");
    });

    it("归档内容冲突时应返回 conflict（拒绝物理删除）", async () => {
      prisma.queue.push({
        deleted: 0,
        online: 1,
        conflicted: 1,
      } as any);

      await expect(service.archiveSingleLog("login", BigInt(2))).resolves.toBe(
        "conflict",
      );
    });

    it("在线行已不存在时应返回 missing（幂等成功）", async () => {
      prisma.queue.push({ deleted: 0, online: 0, conflicted: 0 } as any);

      await expect(
        service.archiveSingleLog("operation", BigInt(3)),
      ).resolves.toBe("missing");
    });

    it("既未删除也未检测到冲突时应保守返回 conflict", async () => {
      // 例如行被并发事务锁住：不能当作成功，也不能物理删除
      prisma.queue.push({ deleted: 0, online: 1, conflicted: 0 } as any);

      await expect(
        service.archiveSingleLog("operation", BigInt(4)),
      ).resolves.toBe("conflict");
    });

    it("登录日志存在内容冲突时应写冲突指标并告警", async () => {
      vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "10");
      // 首批不足 batchSize 且探测到积压 → 走「仍有积压」分支
      prisma.setPending(true);
      prisma.queue.push({ deleted: 1, inserted: 1, conflicted: 1 } as any);
      const warn = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});

      await service.archiveBefore(new Date(), { domains: ["login"] });

      // 计数带 7 天滚动 TTL，避免死 key 永久驻留
      expect(redis.incr).toHaveBeenCalledWith(
        "metrics:log:archive:conflict",
        7 * 24 * 60 * 60,
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("主键与归档相同但内容不同"),
      );
    });

    it("冲突指标写入失败不应影响归档结果", async () => {
      vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "10");
      redis.incr = vi.fn().mockRejectedValue(new Error("redis down"));
      prisma.queue.push({ deleted: 1, inserted: 1, conflicted: 1 } as any);
      vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

      const result = await service.archiveBefore(new Date(), {
        domains: ["login"],
      });

      expect(result.loginLogs).toBe(1);
    });
  });

  describe("定时任务异常兜底", () => {
    it("归档抛错时应记录错误而不是让定时任务崩溃", async () => {
      vi.stubEnv("LOG_RETENTION_DAYS", "30");
      prisma.queue.push(new Error("db down"));
      const error = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      // cleanup 内部会把首个错误抛给调用方，定时任务负责吞掉并记日志
      vi.spyOn(service, "cleanup").mockRejectedValueOnce(new Error("boom"));
      // 跳过重试退避等待
      (service as any).sleep = vi.fn().mockResolvedValue(undefined);

      await expect(service.handleCron()).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledWith(
        "定时归档过期日志失败",
        expect.any(String),
      );
    });
  });
});

describe("LogRetentionService 归档表清理", () => {
  let prisma: ReturnType<typeof createPrisma>;
  let redis: ReturnType<typeof createRedis>;
  let service: LogRetentionService;

  beforeEach(() => {
    prisma = createPrisma();
    redis = createRedis();
    service = new LogRetentionService(prisma as any, redis as any);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** 只统计真正打到归档表清理的查询（SQL 含 doomed 标记） */
  const purgeCalls = () =>
    prisma.$queryRaw.mock.calls.filter((call) =>
      String(call[0]).includes("doomed"),
    );

  it("应按 archived_at 分批删除两类归档表", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "2");
    prisma.purgeQueue.push({ deleted: 2 }, { deleted: 0 }, { deleted: 1 });

    const result = await service.purgeArchives(365);

    expect(result).toEqual({
      operationLogs: 2,
      loginLogs: 1,
      truncated: false,
    });
    expect(purgeCalls()).toHaveLength(3);
    const firstArgs = purgeCalls()[0] ?? [];
    // 按 archived_at 的截止时间与批大小都应作为参数传入
    expect(firstArgs.some((arg) => arg instanceof Date)).toBe(true);
    expect(firstArgs).toContain(2);
    expect(String(firstArgs[0])).toContain("archived_at");
  });

  it("未配置归档保留期时应按默认 365 天清理", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    prisma.queue.push({ deleted: 0, inserted: 0 }, { deleted: 0, inserted: 0 });

    await service.handleCron();

    const purge = purgeCalls();
    expect(purge).toHaveLength(2);
    const cutoff = purge[0]?.find((arg) => arg instanceof Date) as Date;
    const expected = Date.now() - 365 * 24 * 60 * 60 * 1000;
    expect(Math.abs(cutoff.getTime() - expected)).toBeLessThan(5000);
  });

  it("LOG_ARCHIVE_RETENTION_DAYS=0 时跳过归档表清理", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "0");
    prisma.queue.push({ deleted: 0, inserted: 0 }, { deleted: 0, inserted: 0 });

    await service.handleCron();

    expect(purgeCalls()).toHaveLength(0);
  });

  it("达到最大批次时应标记 truncated 并告警", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "2");
    vi.stubEnv("LOG_ARCHIVE_MAX_BATCHES", "2");
    prisma.purgeQueue.push({ deleted: 2 }, { deleted: 2 }, { deleted: 0 });
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});

    const result = await service.purgeArchives(365);

    expect(result).toEqual({
      operationLogs: 4,
      loginLogs: 0,
      truncated: true,
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("达到最大批次"));
  });

  it("操作日志归档表清理失败时仍清理登录日志并抛出首个错误", async () => {
    prisma.purgeQueue.push(new Error("operation purge failed"), {
      deleted: 0,
    });

    await expect(service.purgeArchives(365)).rejects.toThrow(
      "operation purge failed",
    );
    expect(purgeCalls()).toHaveLength(2);
  });

  it("登录日志归档表清理失败时抛出登录日志错误", async () => {
    prisma.purgeQueue.push({ deleted: 1 }, new Error("login purge failed"));

    await expect(service.purgeArchives(365)).rejects.toThrow(
      "login purge failed",
    );
    expect(purgeCalls()).toHaveLength(2);
  });

  it("归档表清理抛出非 Error 值时统一归一为 Error", async () => {
    const cases: Array<{ thrown: unknown; message: string }> = [
      { thrown: "string failure", message: "string failure" },
      { thrown: 42, message: "42" },
      { thrown: true, message: "true" },
      { thrown: { reason: "unknown" }, message: "日志归档失败：未知异常" },
    ];

    for (const { thrown, message } of cases) {
      prisma.purgeQueue.push({ deleted: 0 }, thrown as Error);
      await expect(service.purgeArchives(365)).rejects.toThrow(message);
    }
  });

  it("归档保留天数非法时应拒绝执行", async () => {
    await expect(service.purgeArchives(0)).rejects.toThrow("retentionDays");
    await expect(service.purgeArchives(Number.NaN)).rejects.toThrow(
      "retentionDays",
    );
    expect(purgeCalls()).toHaveLength(0);
  });

  it("定时任务中归档表清理失败不应崩溃", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    prisma.queue.push({ deleted: 0, inserted: 0 }, { deleted: 0, inserted: 0 });
    const error = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    vi.spyOn(service, "purgeArchives").mockRejectedValueOnce(new Error("boom"));
    // 跳过重试退避等待
    (service as any).sleep = vi.fn().mockResolvedValue(undefined);

    await expect(service.handleCron()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      "定时清理归档日志失败",
      expect.any(String),
    );
  });
});

describe("LogRetentionService 定时任务", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** 构造带调度器 mock 的实例 */
  function createScheduled() {
    const addCronJob = vi.fn();
    const service = new LogRetentionService(
      {} as any,
      {} as any,
      {
        addCronJob,
      } as any,
    );
    return { service, addCronJob };
  }

  it("应按配置时区注册每日 3 点任务", () => {
    const { service, addCronJob } = createScheduled();
    vi.stubEnv("LOG_RETENTION_TIMEZONE", "UTC");

    service.onModuleInit();

    expect(addCronJob).toHaveBeenCalledTimes(1);
    const [name, job] = addCronJob.mock.calls[0] ?? [];
    expect(name).toBe("log-retention");
    expect(job.cronTime.source).toBe(CronExpression.EVERY_DAY_AT_3AM);
    expect(job.cronTime.timeZone).toBe("UTC");
    void job.stop();
  });

  it("未配置时区时默认使用东八区，避免容器 UTC 下 03:00 偏移", () => {
    const { service, addCronJob } = createScheduled();

    service.onModuleInit();

    const [, job] = addCronJob.mock.calls[0] ?? [];
    expect(job.cronTime.timeZone).toBe("Asia/Shanghai");
    void job.stop();
  });

  it("没有调度器时不应注册任务", () => {
    const service = new LogRetentionService({} as any, {} as any);
    expect(() => service.onModuleInit()).not.toThrow();
  });

  it("关闭时应停止并移除定时任务", () => {
    const stop = vi.fn();
    const deleteCronJob = vi.fn();
    const service = new LogRetentionService(
      {} as any,
      {} as any,
      {
        addCronJob: vi.fn(),
        getCronJob: vi.fn().mockReturnValue({ stop }),
        deleteCronJob,
      } as any,
    );

    service.onModuleDestroy();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(deleteCronJob).toHaveBeenCalledWith("log-retention");
  });

  it("关闭后失败任务不应继续重试", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    const service = new LogRetentionService({} as any, {} as any);
    const cleanup = vi
      .spyOn(service, "cleanup")
      .mockRejectedValue(new Error("boom"));
    (service as any).sleep = vi.fn().mockResolvedValue(undefined);

    service.onModuleDestroy();
    await service.handleCron();

    expect(cleanup).not.toHaveBeenCalled();
  });
});

describe("LogRetentionService 定时归档指标", () => {
  let prisma: ReturnType<typeof createPrisma>;
  let redis: ReturnType<typeof createRedis>;
  let service: LogRetentionService;

  /** 重置共享统计，避免用例间相互污染 */
  function resetArchiveStats(): void {
    Object.assign(LOG_ARCHIVE_STATS, {
      lastSuccessTimestampSeconds: 0,
      lastDurationSeconds: 0,
      running: false,
      runningStartedAtMs: 0,
      archivedOperationRows: 0,
      archivedLoginRows: 0,
      purgedOperationRows: 0,
      purgedLoginRows: 0,
      failedRuns: 0,
      catchUpRuns: 0,
    });
  }

  beforeEach(() => {
    resetArchiveStats();
    prisma = createPrisma();
    redis = createRedis();
    service = new LogRetentionService(prisma as any, redis as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetArchiveStats();
  });

  it("成功运行应更新最近成功时间、耗时与归档/清理行数", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "365");
    prisma.queue.push({ deleted: 2, inserted: 2 }, { deleted: 1, inserted: 1 });
    prisma.purgeQueue.push({ deleted: 4 }, { deleted: 3 });

    await service.handleCron();

    expect(LOG_ARCHIVE_STATS.running).toBe(false);
    expect(LOG_ARCHIVE_STATS.runningStartedAtMs).toBe(0);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBeGreaterThan(0);
    expect(LOG_ARCHIVE_STATS.lastDurationSeconds).toBeGreaterThanOrEqual(0);
    expect(LOG_ARCHIVE_STATS.archivedOperationRows).toBe(2);
    expect(LOG_ARCHIVE_STATS.archivedLoginRows).toBe(1);
    expect(LOG_ARCHIVE_STATS.purgedOperationRows).toBe(4);
    expect(LOG_ARCHIVE_STATS.purgedLoginRows).toBe(3);
  });

  it("归档失败应重置运行状态且不推进最近成功时间", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "0");
    LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds = 123;
    vi.spyOn(service, "cleanup").mockRejectedValue(new Error("boom"));
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    (service as any).sleep = vi.fn().mockResolvedValue(undefined);

    await service.handleCron();

    expect(LOG_ARCHIVE_STATS.running).toBe(false);
    expect(LOG_ARCHIVE_STATS.runningStartedAtMs).toBe(0);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBe(123);
    expect(LOG_ARCHIVE_STATS.lastDurationSeconds).toBeGreaterThanOrEqual(0);
  });

  it("归档表清理失败时不算完整成功", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "365");
    prisma.queue.push({ deleted: 0, inserted: 0 }, { deleted: 0, inserted: 0 });
    vi.spyOn(service, "purgeArchives").mockRejectedValue(
      new Error("purge boom"),
    );
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    (service as any).sleep = vi.fn().mockResolvedValue(undefined);

    await service.handleCron();

    expect(LOG_ARCHIVE_STATS.running).toBe(false);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBe(0);
  });

  it("关闭整套保留任务时不更新任何统计", async () => {
    vi.stubEnv("LOG_RETENTION_DAYS", "0");
    LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds = 123;

    await service.handleCron();

    expect(LOG_ARCHIVE_STATS).toMatchObject({
      lastSuccessTimestampSeconds: 123,
      lastDurationSeconds: 0,
      running: false,
      runningStartedAtMs: 0,
    });
  });
});

describe("LogRetentionService 调度可靠性与关闭（#359）", () => {
  let prisma: ReturnType<typeof createPrisma>;
  let redis: ReturnType<typeof createStatefulRedis>;
  let service: LogRetentionService;

  /** 重置共享统计，避免用例间相互污染 */
  function resetStats(): void {
    Object.assign(LOG_ARCHIVE_STATS, {
      lastSuccessTimestampSeconds: 0,
      lastDurationSeconds: 0,
      running: false,
      runningStartedAtMs: 0,
      archivedOperationRows: 0,
      archivedLoginRows: 0,
      purgedOperationRows: 0,
      purgedLoginRows: 0,
      failedRuns: 0,
      catchUpRuns: 0,
    });
  }

  beforeEach(() => {
    resetStats();
    // 只替换 Date，保证需求解超时的计时器仍是真实计时器
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-21T04:00:00Z"));
    vi.stubEnv("LOG_RETENTION_TIMEZONE", "Asia/Shanghai");
    vi.stubEnv("LOG_RETENTION_DAYS", "30");
    vi.stubEnv("LOG_ARCHIVE_RETENTION_DAYS", "0");
    prisma = createPrisma();
    redis = createStatefulRedis();
    service = new LogRetentionService(prisma as any, redis as any);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetStats();
  });

  it("启动时检测到上一窗口未成功应补跑并持久化最近成功窗口", async () => {
    prisma.queue.push({ deleted: 0, inserted: 0 }, { deleted: 0, inserted: 0 });
    redis.store.set(
      REDIS_KEYS.LOG_RETENTION_STATE,
      JSON.stringify({
        version: 1,
        lastSuccessWindow: "2026-12-20",
        lastSuccessAtMs: Date.UTC(2026, 11, 20, 19),
      }),
    );

    await service.catchUpMissedWindow();

    expect(prisma.$queryRaw).toHaveBeenCalled();
    expect(LOG_ARCHIVE_STATS.catchUpRuns).toBe(1);
    const saved = JSON.parse(
      redis.store.get(REDIS_KEYS.LOG_RETENTION_STATE) ?? "{}",
    );
    expect(saved.lastSuccessWindow).toBe("2026-12-21");
    expect(saved.lastSuccessAtMs).toEqual(expect.any(Number));

    // 同一窗口已成功后再触发启动检测应直接跳过
    const calls = prisma.$queryRaw.mock.calls.length;
    await service.catchUpMissedWindow();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(calls);
  });

  it("启动时最近到期窗口已成功则跳过补跑并恢复历史成功时间", async () => {
    const storedAtMs = Date.UTC(2026, 11, 21, 0);
    redis.store.set(
      REDIS_KEYS.LOG_RETENTION_STATE,
      JSON.stringify({
        version: 1,
        lastSuccessWindow: "2026-12-21",
        lastSuccessAtMs: storedAtMs,
      }),
    );

    await service.catchUpMissedWindow();

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(LOG_ARCHIVE_STATS.catchUpRuns).toBe(0);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBe(
      Math.floor(storedAtMs / 1000),
    );
  });

  it("多实例同一窗口只执行一次（抢占失败与已完成状态都跳过）", async () => {
    const serviceB = new LogRetentionService(prisma as any, redis as any);
    let releaseCleanup!: (value: {
      operationLogs: number;
      loginLogs: number;
      truncated: boolean;
      conflicted: boolean;
    }) => void;
    const cleanupGate = new Promise<{
      operationLogs: number;
      loginLogs: number;
      truncated: boolean;
      conflicted: boolean;
    }>((resolve) => {
      releaseCleanup = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const cleanupA = vi.spyOn(service, "cleanup").mockImplementation(() => {
      markStarted();
      return cleanupGate;
    });
    const cleanupB = vi.spyOn(serviceB, "cleanup");

    const runA = service.handleCron();
    await started;
    expect(redis.store.has("log:retention:claim:2026-12-21")).toBe(true);

    await serviceB.handleCron();
    expect(cleanupB).not.toHaveBeenCalled();

    releaseCleanup({
      operationLogs: 0,
      loginLogs: 0,
      truncated: false,
      conflicted: false,
    });
    await runA;
    expect(cleanupA).toHaveBeenCalledTimes(1);

    const serviceC = new LogRetentionService(prisma as any, redis as any);
    const cleanupC = vi.spyOn(serviceC, "cleanup");
    await serviceC.handleCron();
    expect(cleanupC).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(LOG_ARCHIVE_STATS.failedRuns).toBe(0);
  });

  it("关闭时应等待当前批次完成并在批次间提前结束", async () => {
    vi.stubEnv("LOG_ARCHIVE_BATCH_SIZE", "2");
    let resolveBatch!: (rows: Array<{ deleted: number; inserted: number }>) => void;
    const batch = new Promise<Array<{ deleted: number; inserted: number }>>(
      (resolve) => {
        resolveBatch = resolve;
      },
    );
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const $queryRaw = vi.fn(() => {
      markStarted();
      return batch;
    });
    const runningService = new LogRetentionService(
      { $queryRaw } as any,
      redis as any,
    );

    const run = runningService.handleCron();
    await started;
    let drained = false;
    const drain = runningService.drain().then(() => {
      drained = true;
    });
    await Promise.resolve();
    // 当前批次尚未完成，drain 必须继续等待
    expect(drained).toBe(false);
    expect(redis.store.has("log:retention:claim:2026-12-21")).toBe(true);

    resolveBatch([{ deleted: 2, inserted: 2 }]);
    await Promise.all([run, drain]);

    expect(drained).toBe(true);
    // 完成当前批次后不应再开启下一批
    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(LOG_ARCHIVE_STATS.running).toBe(false);
    // 关闭中止不算失败，也不推进最近成功窗口
    expect(LOG_ARCHIVE_STATS.failedRuns).toBe(0);
    expect(redis.store.has("log:retention:claim:2026-12-21")).toBe(false);
    const saved = redis.store.get(REDIS_KEYS.LOG_RETENTION_STATE);
    if (saved) {
      expect(JSON.parse(saved).lastSuccessWindow).toBeUndefined();
    }
  });

  it("关闭等待超过上限时应停止等待并告警", async () => {
    let resolveBatch!: (rows: Array<{ deleted: number; inserted: number }>) => void;
    const batch = new Promise<Array<{ deleted: number; inserted: number }>>(
      (resolve) => {
        resolveBatch = resolve;
      },
    );
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const $queryRaw = vi.fn(() => {
      markStarted();
      return batch;
    });
    const runningService = new LogRetentionService(
      { $queryRaw } as any,
      redis as any,
    );
    (runningService as any).shutdownWaitMs = 20;
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});

    const run = runningService.handleCron();
    await started;
    const begin = performance.now();
    await runningService.drain();
    const elapsed = performance.now() - begin;

    expect(elapsed).toBeGreaterThanOrEqual(15);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("等待日志归档批次结束超时"),
    );

    // 放行挂起批次，避免后台任务悬挂
    resolveBatch([{ deleted: 0, inserted: 0 }]);
    await run;
  });

  it("重试耗尽应累计失败指标、持久化失败窗口并释放窗口抢占", async () => {
    vi.spyOn(service, "cleanup").mockRejectedValue(new Error("boom"));
    (service as any).sleep = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});

    await service.handleCron();

    expect(LOG_ARCHIVE_STATS.failedRuns).toBe(1);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBe(0);
    const saved = JSON.parse(
      redis.store.get(REDIS_KEYS.LOG_RETENTION_STATE) ?? "{}",
    );
    expect(saved.lastFailureWindow).toBe("2026-12-21");
    expect(saved.lastFailureMessage).toContain("boom");
    expect(saved.lastSuccessWindow).toBeUndefined();
    expect(redis.store.has("log:retention:claim:2026-12-21")).toBe(false);

    // 释放抢占后同一窗口允许重试，成功后不再重复失败计数
    const cleanup = vi.spyOn(service, "cleanup").mockResolvedValue({
      operationLogs: 0,
      loginLogs: 0,
      truncated: false,
      conflicted: false,
    });
    cleanup.mockClear();
    await service.handleCron();

    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(LOG_ARCHIVE_STATS.failedRuns).toBe(1);
    const recovered = JSON.parse(
      redis.store.get(REDIS_KEYS.LOG_RETENTION_STATE) ?? "{}",
    );
    expect(recovered.lastSuccessWindow).toBe("2026-12-21");
  });
});

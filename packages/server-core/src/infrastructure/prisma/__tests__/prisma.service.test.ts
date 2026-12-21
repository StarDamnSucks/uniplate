/**
 * @file PrismaService 配置测试
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDatabaseUrl,
  classifyPrismaQuery,
  createSlowQueryHandler,
  DEFAULT_SLOW_QUERY_MS,
  extractPoolMetrics,
  notifyPrismaQuery,
  PrismaService,
  registerPrismaQueryObserver,
  resolveSlowQueryThreshold,
  SLOW_QUERY_MAX_LENGTH,
} from "../prisma.service";
import { requestContextStore } from "../../../common/request-context";

describe("PrismaService DATABASE_URL", () => {
  const original = process.env["DATABASE_URL"];

  afterEach(() => {
    if (original === undefined) delete process.env["DATABASE_URL"];
    else process.env["DATABASE_URL"] = original;
  });

  it("缺少 DATABASE_URL 时应直接抛错而不是回退到硬编码连接串", () => {
    delete process.env["DATABASE_URL"];

    expect(() => new PrismaService()).toThrow("DATABASE_URL");
  });
});

describe("PrismaService 运行时代理", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("模型访问器存在且带软删除/审计扩展", () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://u:p@localhost:5432/uniplate_test",
    );
    const service = new PrismaService();
    expect(service.sysUser).toBeDefined();
    expect(
      (service as any)._extensions.getAllQueryCallbacks(
        "SysUser",
        "findMany",
      ).length,
    ).toBeGreaterThan(0);
    expect(typeof service.$on).toBe("function");
    expect(service instanceof PrismaService).toBe(true);
    void service.$disconnect();
  });

  it("生命周期方法走扩展客户端", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://u:p@localhost:5432/uniplate_test",
    );
    const service = new PrismaService();
    const extended = (service as any).extendedClient;
    const connect = vi.spyOn(extended, "$connect").mockResolvedValue(undefined);
    const disconnect = vi
      .spyOn(extended, "$disconnect")
      .mockResolvedValue(undefined);

    await service.onModuleInit();
    await service.onModuleDestroy();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("buildDatabaseUrl", () => {
  const raw = "postgresql://u:p@localhost:5432/uniplate";

  it("默认补齐连接池参数与 30s 语句超时", () => {
    const url = new URL(buildDatabaseUrl(raw, {}));

    expect(url.searchParams.get("connection_limit")).toBe("20");
    expect(url.searchParams.get("pool_timeout")).toBe("10");
    expect(url.searchParams.get("options")).toBe(
      "-c statement_timeout=30000",
    );
  });

  it("环境变量可覆盖连接池与语句超时", () => {
    const url = new URL(
      buildDatabaseUrl(raw, {
        DB_CONNECTION_LIMIT: "5",
        DB_POOL_TIMEOUT: "3",
        DB_STATEMENT_TIMEOUT_MS: "5000",
      }),
    );

    expect(url.searchParams.get("connection_limit")).toBe("5");
    expect(url.searchParams.get("pool_timeout")).toBe("3");
    expect(url.searchParams.get("options")).toBe("-c statement_timeout=5000");
  });

  it("连接串里已有的参数优先，不被覆盖", () => {
    const url = new URL(
      buildDatabaseUrl(
        `${raw}?connection_limit=9&options=-c%20statement_timeout%3D1000`,
        { DB_CONNECTION_LIMIT: "5", DB_STATEMENT_TIMEOUT_MS: "5000" },
      ),
    );

    expect(url.searchParams.get("connection_limit")).toBe("9");
    expect(url.searchParams.get("options")).toContain("statement_timeout=1000");
  });

  it("已有其他 options 时追加语句超时", () => {
    const url = new URL(
      buildDatabaseUrl(`${raw}?options=-c%20search_path%3Dpublic`, {
        DB_STATEMENT_TIMEOUT_MS: "7000",
      }),
    );

    expect(url.searchParams.get("options")).toBe(
      "-c search_path=public -c statement_timeout=7000",
    );
  });
});

describe("resolveSlowQueryThreshold", () => {
  it("未设置或非法值回退默认阈值", () => {
    expect(resolveSlowQueryThreshold({})).toBe(DEFAULT_SLOW_QUERY_MS);
    expect(resolveSlowQueryThreshold({ DB_SLOW_QUERY_MS: "abc" })).toBe(
      DEFAULT_SLOW_QUERY_MS,
    );
    expect(resolveSlowQueryThreshold({ DB_SLOW_QUERY_MS: "-1" })).toBe(
      DEFAULT_SLOW_QUERY_MS,
    );
  });

  it("合法值原样使用，0 表示关闭", () => {
    expect(resolveSlowQueryThreshold({ DB_SLOW_QUERY_MS: "500" })).toBe(500);
    expect(resolveSlowQueryThreshold({ DB_SLOW_QUERY_MS: "0" })).toBe(0);
  });
});

describe("createSlowQueryHandler", () => {
  it("低于阈值不记录，达到阈值记录 SQL 模板与耗时", () => {
    const onSlowQuery = vi.fn();
    const handler = createSlowQueryHandler(200, onSlowQuery);

    handler({ query: "SELECT * FROM t WHERE id = $1", duration: 199, target: "db" });
    expect(onSlowQuery).not.toHaveBeenCalled();

    handler({ query: "SELECT * FROM t WHERE id = $1", duration: 200, target: "db" });
    expect(onSlowQuery).toHaveBeenCalledTimes(1);
    const [record] = onSlowQuery.mock.calls[0]!;
    expect(record.message).toContain("200ms");
    expect(record.message).toContain("SELECT * FROM t WHERE id = $1");
    expect(record.durationMs).toBe(200);
    expect(record.thresholdMs).toBe(200);
    expect(record.target).toBe("db");
    expect(record.query).toBe("SELECT * FROM t WHERE id = $1");
  });

  it("超长 SQL 截断，避免日志被巨大的 IN 列表撑爆", () => {
    const onSlowQuery = vi.fn();
    const handler = createSlowQueryHandler(1, onSlowQuery);
    const query = `SELECT ${"x".repeat(SLOW_QUERY_MAX_LENGTH + 100)}`;

    handler({ query, duration: 10, target: "db" });

    const [record] = onSlowQuery.mock.calls[0]!;
    expect(record.query.endsWith("…")).toBe(true);
    expect(record.query.length).toBeLessThan(SLOW_QUERY_MAX_LENGTH + 100);
  });

  it("只记录 SQL 模板，不把参数值写进日志", () => {
    const onSlowQuery = vi.fn();
    const handler = createSlowQueryHandler(1, onSlowQuery);
    // 真实 Prisma 事件还带 params；即便调用方误传也不能出现在日志里
    handler({
      query: "SELECT * FROM sys_user WHERE username = $1",
      duration: 42,
      target: "db",
      params: '["admin-secret"]',
    } as never);

    const [record] = onSlowQuery.mock.calls[0]!;
    expect(record.message).not.toContain("admin-secret");
    expect(JSON.stringify(record)).not.toContain("admin-secret");
  });

  it("在请求上下文中记录 requestId，便于日志平台按请求检索", () => {
    const onSlowQuery = vi.fn();
    const handler = createSlowQueryHandler(1, onSlowQuery);

    requestContextStore.run({ requestId: "req-123" }, () => {
      handler({ query: "SELECT 1", duration: 5, target: "db" });
    });

    const [record] = onSlowQuery.mock.calls[0]!;
    expect(record.requestId).toBe("req-123");
    expect(record.message).toContain("requestId=req-123");
  });
});

describe("extractPoolMetrics", () => {
  it("提取连接池使用、可用与等待数", () => {
    expect(
      extractPoolMetrics({
        gauges: [
          { key: "prisma_pool_connections_open", value: 6 },
          { key: "prisma_pool_connections_busy", value: 4 },
          { key: "prisma_pool_connections_idle", value: 2 },
          { key: "prisma_client_queries_wait", value: 3 },
          { key: "prisma_client_queries_active", value: 4 },
        ],
      }),
    ).toEqual({ open: 6, used: 4, available: 2, waiting: 3 });
  });

  it("字段缺失时返回 null，由调用方保留上一次采样", () => {
    expect(extractPoolMetrics({})).toBeNull();
    expect(
      extractPoolMetrics({
        gauges: [{ key: "prisma_pool_connections_open", value: 1 }],
      }),
    ).toBeNull();
  });
});

describe("classifyPrismaQuery", () => {
  it("只返回白名单内的 SQL 操作类型", () => {
    expect(classifyPrismaQuery("SELECT * FROM sys_user")).toBe("SELECT");
    expect(classifyPrismaQuery("  insert into t values ($1)")).toBe("INSERT");
    expect(classifyPrismaQuery("UPDATE t SET a = $1")).toBe("UPDATE");
    expect(classifyPrismaQuery("DELETE FROM t")).toBe("DELETE");
    expect(classifyPrismaQuery("BEGIN")).toBe("BEGIN");
    expect(classifyPrismaQuery("COMMIT")).toBe("COMMIT");
    expect(classifyPrismaQuery("ROLLBACK")).toBe("ROLLBACK");
  });

  it("跳过前导注释，未知或 CTE 语句归一为 OTHER", () => {
    expect(classifyPrismaQuery("-- 注释\nSELECT 1")).toBe("SELECT");
    expect(classifyPrismaQuery("/* 注释 */ UPDATE t SET a = 1")).toBe("UPDATE");
    expect(classifyPrismaQuery("WITH x AS (SELECT 1) SELECT * FROM x")).toBe(
      "OTHER",
    );
    expect(classifyPrismaQuery("SHOW search_path")).toBe("OTHER");
    expect(classifyPrismaQuery("-- 只有注释")).toBe("OTHER");
    expect(classifyPrismaQuery("")).toBe("OTHER");
  });
});

describe("registerPrismaQueryObserver", () => {
  it("应通知已注册观测器，异常观测器不影响其它观测器与查询", () => {
    const received: Array<[string, number]> = [];
    const offBad = registerPrismaQueryObserver(() => {
      throw new Error("observer failed");
    });
    const offGood = registerPrismaQueryObserver((operation, duration) => {
      received.push([operation, duration]);
    });
    try {
      notifyPrismaQuery("SELECT", 0.125);
      notifyPrismaQuery("UPDATE", Number.NaN);
      notifyPrismaQuery("DELETE", -1);
    } finally {
      offBad();
      offGood();
    }

    expect(received).toEqual([
      ["SELECT", 0.125],
      ["UPDATE", 0],
      ["DELETE", 0],
    ]);
  });

  it("注销后不再收到通知", () => {
    const observer = vi.fn();
    const off = registerPrismaQueryObserver(observer);
    off();

    notifyPrismaQuery("SELECT", 0.01);

    expect(observer).not.toHaveBeenCalled();
  });
});

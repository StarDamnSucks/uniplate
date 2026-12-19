/**
 * @file PrismaService 配置测试
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDatabaseUrl,
  createSlowQueryHandler,
  DEFAULT_SLOW_QUERY_MS,
  extractPoolMetrics,
  PrismaService,
  resolveSlowQueryThreshold,
  SLOW_QUERY_MAX_LENGTH,
} from "../prisma.service";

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
    const [message] = onSlowQuery.mock.calls[0]!;
    expect(message).toContain("200ms");
    expect(message).toContain("SELECT * FROM t WHERE id = $1");
  });

  it("超长 SQL 截断，避免日志被巨大的 IN 列表撑爆", () => {
    const onSlowQuery = vi.fn();
    const handler = createSlowQueryHandler(1, onSlowQuery);
    const query = `SELECT ${"x".repeat(SLOW_QUERY_MAX_LENGTH + 100)}`;

    handler({ query, duration: 10, target: "db" });

    const [message] = onSlowQuery.mock.calls[0]!;
    expect(message.endsWith("…")).toBe(true);
    expect(message.length).toBeLessThan(SLOW_QUERY_MAX_LENGTH + 100);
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

    const [message] = onSlowQuery.mock.calls[0]!;
    expect(message).not.toContain("admin-secret");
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

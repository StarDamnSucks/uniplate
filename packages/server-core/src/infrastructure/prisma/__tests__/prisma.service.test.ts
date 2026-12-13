/**
 * @file PrismaService 配置测试
 */
import { afterEach, describe, expect, it } from "vitest";
import { buildDatabaseUrl, PrismaService } from "../prisma.service";

describe("PrismaService DATABASE_URL", () => {
  const original = process.env.DATABASE_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = original;
  });

  it("缺少 DATABASE_URL 时应直接抛错而不是回退到硬编码连接串", () => {
    delete process.env.DATABASE_URL;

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

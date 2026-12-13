/**
 * @file PrismaService 配置测试
 */
import { afterEach, describe, expect, it } from "vitest";
import { PrismaService } from "../prisma.service";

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

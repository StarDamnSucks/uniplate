/**
 * @file 集成测试数据库重置守卫单元测试
 *
 * 验证 resetDatabase 不会误清远端 staging 的 *_test 库。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { resetDatabase } from "./integration/helpers/sql-fixture";

/** 仅满足 resetDatabase 调用的最小 Prisma 替身 */
function createPrisma() {
  return {
    $executeRawUnsafe: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn().mockResolvedValue([]),
    $queryRawUnsafe: vi.fn().mockResolvedValue([]),
  };
}

describe("resetDatabase 守卫", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("拒绝重置远端测试库主机", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://user:pass@db.example.com:5432/uniplate_test",
    );
    const prisma = createPrisma();

    await expect(resetDatabase(prisma as never)).rejects.toThrow(
      "远程数据库主机",
    );
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });

  it("显式放行后才允许远端测试库", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://user:pass@db.example.com:5432/uniplate_test",
    );
    vi.stubEnv("INTEGRATION_ALLOW_REMOTE_DB", "1");
    const prisma = createPrisma();

    await expect(resetDatabase(prisma as never)).resolves.toBeUndefined();
    expect(prisma.$executeRawUnsafe).toHaveBeenCalled();
  });

  it("本机测试库无需额外开关", async () => {
    vi.stubEnv(
      "DATABASE_URL",
      "postgresql://user:pass@127.0.0.1:5432/uniplate_itest",
    );
    const prisma = createPrisma();

    await expect(resetDatabase(prisma as never)).resolves.toBeUndefined();
  });

  it.each([
    "uniplate_latest",
    "contest",
    "mytest_dev",
    "production_test",
  ])("拒绝名称仅包含 test 子串的库: %s", async (databaseName) => {
    vi.stubEnv(
      "DATABASE_URL",
      `postgresql://user:pass@127.0.0.1:5432/${databaseName}`,
    );
    const prisma = createPrisma();

    await expect(resetDatabase(prisma as never)).rejects.toThrow(
      "拒绝重置非测试数据库",
    );
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
  });
});

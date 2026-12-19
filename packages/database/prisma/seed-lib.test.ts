import { afterEach, describe, expect, it, vi } from "vitest";

import {
  REDIS_KEY_PATTERNS,
  REDIS_KEYS,
} from "@uniplate/contracts/server";

import {
  buildSeedCachePlan,
  invalidateSeedCaches,
} from "./seed-cache";
import {
  assertAdminPasswordStrength,
  assertSeedAllowed,
  buildSequenceSyncSql,
  cleanObsoleteMenus,
  findExistingMenuId,
} from "./seed-lib";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("seed 安全断言", () => {
  it("拒绝弱口令", () => {
    expect(() => assertAdminPasswordStrength("123456")).toThrow(/强度不足/);
    expect(() => assertAdminPasswordStrength("password")).toThrow(/强度不足/);
    expect(() => assertAdminPasswordStrength("admin@123")).toThrow(/强度不足/);
    expect(() => assertAdminPasswordStrength("qwerty123!")).toThrow(/强度不足/);
    expect(() => assertAdminPasswordStrength("Admin@123")).toThrow(/强度不足/);
    expect(() => assertAdminPasswordStrength("Rush2112")).toThrow(/强度不足/);
    expect(() => assertAdminPasswordStrength("Secure123")).not.toThrow();
    expect(() => assertAdminPasswordStrength("Uniplate@2026")).not.toThrow();
  });

  it("未设置 SEED_ALLOW_DESTRUCTIVE 时拒绝执行", () => {
    vi.stubEnv("SEED_ALLOW_DESTRUCTIVE", "");
    expect(() => assertSeedAllowed()).toThrow(/SEED_ALLOW_DESTRUCTIVE/);
  });

  it("开发环境缺省密码为 admin123", () => {
    vi.stubEnv("SEED_ALLOW_DESTRUCTIVE", "true");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SEED_ADMIN_PASSWORD", "");
    expect(assertSeedAllowed()).toBe("admin123");
  });

  it("非开发/测试环境无密码时拒绝执行", () => {
    vi.stubEnv("SEED_ALLOW_DESTRUCTIVE", "true");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SEED_ADMIN_PASSWORD", "");
    expect(() => assertSeedAllowed()).toThrow(/SEED_ADMIN_PASSWORD/);
  });
});

describe("seed 缓存 key 契约", () => {
  it("SCAN 模式必须是 golden 值", () => {
    expect(REDIS_KEY_PATTERNS).toEqual({
      PERM_VERSION: "perm:ver:*",
      USER_STATUS_VERSION: "cache:user:status:ver:*",
      PERM_USER: "perm:user:*",
      DATA_SCOPE: "cache:datascope:[0-9]*",
      DEPTS_FLAT: "cache:depts:flat",
      DEPT_NAME: "cache:dept:name:*",
      USER_STATUS: "cache:user:status:[0-9]*",
    });
    expect(REDIS_KEY_PATTERNS.PERM_USER).not.toContain("perm:ver");
    expect(REDIS_KEY_PATTERNS.DATA_SCOPE).not.toBe(
      `${REDIS_KEYS.CACHE_DATA_SCOPE}*`,
    );
  });

  it("失效计划包含固定 key 与 7 个模式", () => {
    const plan = buildSeedCachePlan();
    expect(plan.incr).toEqual([
      REDIS_KEYS.CACHE_MENUS_VERSION,
      REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
      REDIS_KEYS.CACHE_DEPTS_VERSION,
    ]);
    expect(plan.del).toEqual([
      REDIS_KEYS.CACHE_MENUS_TREE,
      REDIS_KEYS.CACHE_MENUS_ALL,
    ]);
    expect(plan.versionPatterns).toHaveLength(2);
    expect(plan.deletePatterns).toHaveLength(5);
  });
});

describe("invalidateSeedCaches", () => {
  function fakeClient() {
    const commands: string[] = [];
    return {
      commands,
      connect: vi.fn(async () => {}),
      incr: vi.fn(async (key: string) => {
        commands.push(`incr ${key}`);
        return 1;
      }),
      del: vi.fn(async (...keys: string[]) => {
        commands.push(`del ${keys.join(",")}`);
        return 1;
      }),
      disconnect: vi.fn(),
      scanStream: vi.fn(
        (_options: { match: string; count: number }): AsyncGenerator<string[]> =>
          (async function* () {})(),
      ),
    };
  }

  it("先 INCR 固定 key，再 DEL，再扫描版本/普通模式", async () => {
    const client = fakeClient();
    await invalidateSeedCaches("redis://localhost:6379/1", client as never);

    expect(client.commands.slice(0, 4)).toEqual([
      `incr ${REDIS_KEYS.CACHE_MENUS_VERSION}`,
      `incr ${REDIS_KEYS.CACHE_DATA_SCOPE_VERSION}`,
      `incr ${REDIS_KEYS.CACHE_DEPTS_VERSION}`,
      `del ${REDIS_KEYS.CACHE_MENUS_TREE},${REDIS_KEYS.CACHE_MENUS_ALL}`,
    ]);
    const patterns = client.scanStream.mock.calls.map(
      ([args]) => (args as { match: string }).match,
    );
    expect(patterns).toEqual([
      REDIS_KEY_PATTERNS.PERM_VERSION,
      REDIS_KEY_PATTERNS.USER_STATUS_VERSION,
      REDIS_KEY_PATTERNS.PERM_USER,
      REDIS_KEY_PATTERNS.DATA_SCOPE,
      REDIS_KEY_PATTERNS.DEPTS_FLAT,
      REDIS_KEY_PATTERNS.DEPT_NAME,
      REDIS_KEY_PATTERNS.USER_STATUS,
    ]);
  });

  it("连接成功但命令失败时必须抛错", async () => {
    const client = fakeClient();
    client.incr.mockRejectedValueOnce(new Error("redis down"));
    await expect(
      invalidateSeedCaches("redis://localhost:6379/1", client as never),
    ).rejects.toThrow(/seed 清理 Redis 缓存失败/);
  });

  it("按模式清理时应跳过分布式锁 key", async () => {
    const client = fakeClient();
    client.scanStream.mockImplementation(
      (_options: { match: string; count: number }) =>
        (async function* () {
          yield ["perm:user:1", "perm:user:1:lock"];
        })(),
    );

    await invalidateSeedCaches("redis://localhost:6379/1", client as never);

    const deleted = client.del.mock.calls.flat();
    expect(deleted).toContain("perm:user:1");
    expect(deleted).not.toContain("perm:user:1:lock");
  });

  it("连接失败时只告警不失败", async () => {
    const client = fakeClient();
    client.connect.mockRejectedValueOnce(new Error("connect failed"));
    await expect(
      invalidateSeedCaches("redis://localhost:6379/1", client as never),
    ).resolves.toBeUndefined();
    expect(client.disconnect).toHaveBeenCalled();
  });
});

describe("cleanObsoleteMenus", () => {
  it("未开启清理开关时不做任何查询", async () => {
    vi.stubEnv("SEED_CLEAN_OBSOLETE_MENUS", "");
    const tx = {
      sysMenu: { findMany: vi.fn(), delete: vi.fn() },
      sysRoleMenu: { deleteMany: vi.fn() },
    };
    await cleanObsoleteMenus(tx as never);
    expect(tx.sysMenu.findMany).not.toHaveBeenCalled();
  });

  it("dry-run 只打印不删除", async () => {
    vi.stubEnv("SEED_CLEAN_OBSOLETE_MENUS", "true");
    vi.stubEnv("SEED_CLEAN_OBSOLETE_MENUS_DRY_RUN", "true");
    const tx = {
      sysMenu: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            { menuId: BigInt(9), parentId: BigInt(1), menuName: "旧菜单" },
          ])
          .mockResolvedValueOnce([
            { menuId: BigInt(9), parentId: BigInt(1), menuName: "旧菜单" },
          ]),
        delete: vi.fn(),
      },
      sysRoleMenu: { deleteMany: vi.fn() },
    };

    await cleanObsoleteMenus(tx as never);

    expect(tx.sysMenu.delete).not.toHaveBeenCalled();
    expect(tx.sysRoleMenu.deleteMany).not.toHaveBeenCalled();
  });

  it("非 dry-run 时先删关联，再按子→父删除", async () => {
    vi.stubEnv("SEED_CLEAN_OBSOLETE_MENUS", "true");
    vi.stubEnv("SEED_CLEAN_OBSOLETE_MENUS_DRY_RUN", "");
    const rows = [
      { menuId: BigInt(1), parentId: BigInt(0), menuName: "父" },
      { menuId: BigInt(2), parentId: BigInt(1), menuName: "子" },
      { menuId: BigInt(3), parentId: BigInt(2), menuName: "孙" },
    ];
    const tx = {
      sysMenu: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([rows[0]])
          .mockResolvedValueOnce(rows),
        delete: vi.fn(),
      },
      sysRoleMenu: { deleteMany: vi.fn() },
    };

    await cleanObsoleteMenus(tx as never);

    expect(tx.sysRoleMenu.deleteMany).toHaveBeenCalledWith({
      where: { menuId: { in: [BigInt(3), BigInt(2), BigInt(1)] } },
    });
    expect(tx.sysMenu.delete.mock.calls.map(([args]) => args.where.menuId)).toEqual(
      [BigInt(3), BigInt(2), BigInt(1)],
    );
  });
});

describe("findExistingMenuId", () => {
  const menu = {
    seedId: 10,
    menuName: "测试菜单",
    menuType: 1,
    orderNum: 1,
    parentId: 0,
    path: "/demo",
    permission: null,
    status: 1,
    metaInfo: "",
    matchSeedId: true,
  };

  it("按主键回退时也必须限定未删除，避免复活已软删菜单", async () => {
    // seed 使用裸 PrismaClient（无软删除扩展），不会自动注入 deleted_at 条件
    const findFirst = vi.fn().mockResolvedValue(null);
    const tx = { sysMenu: { findFirst } } as any;

    await expect(findExistingMenuId(tx, menu)).resolves.toBeNull();

    const idCall = findFirst.mock.calls.find(
      ([args]: any[]) => args.where.menuId !== undefined,
    );
    expect(idCall?.[0].where).toEqual({
      menuId: BigInt(10),
      deletedAt: null,
    });
  });
});

describe("buildSequenceSyncSql", () => {
  it("空表时应让 nextval 从 1 开始（三参数 setval）", () => {
    const sql = buildSequenceSyncSql("sys_user", "user_id");
    expect(sql).toContain("COALESCE(MAX(user_id), 1)");
    expect(sql).toContain("MAX(user_id) IS NOT NULL");
    expect(sql).toContain("sys_user");
  });
});

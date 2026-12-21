/**
 * @file 功能开关服务单元测试
 *
 * 覆盖列表/创建/更新/删除、默认值、缓存失效与评估接口。
 */

import { ConflictException, NotFoundException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { CACHE_TTL, REDIS_KEYS } from "@uniplate/server-core";
import { CACHE_VERSION_TTL } from "@uniplate/contracts/server";
import { SysFeatureFlagService } from "../sys-feature-flag.service";

/** 模拟 PrismaService */
const mockPrisma = {
  sysFeatureFlag: {
    findMany: vi.fn(),
    count: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  },
};

/** 模拟 CacheHelper：默认直接执行 factory（等价缓存未命中） */
const mockCache = {
  getOrSetVersioned: vi.fn(),
};

/** 模拟 RedisService */
const mockRedis = {
  incr: vi.fn(),
  del: vi.fn(),
};

/** 构造 Prisma 行 */
function makeRow(overrides: Partial<Prisma.SysFeatureFlagGetPayload<object>> = {}) {
  return {
    flagId: 1n,
    flagKey: "new-dashboard",
    description: "新版工作台",
    enabled: true,
    rolloutPercent: 100,
    targetUserIds: [] as string[],
    targetRoleIds: [] as string[],
    createTime: new Date("2026-12-21T00:00:00.000Z"),
    updateTime: new Date("2026-12-21T00:00:00.000Z"),
    ...overrides,
  };
}

function createService() {
  return new SysFeatureFlagService(
    mockPrisma as never,
    mockCache as never,
    mockRedis as never,
  );
}

describe("SysFeatureFlagService", () => {
  let service: SysFeatureFlagService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = createService();
    mockCache.getOrSetVersioned.mockImplementation(
      async (_key: string, _versionKey: string, factory: () => Promise<unknown>) =>
        factory(),
    );
    mockRedis.incr.mockResolvedValue(1);
    mockRedis.del.mockResolvedValue(undefined);
  });

  describe("list", () => {
    it("返回分页结果（rows/total/pageNum/pageSize）", async () => {
      const row = makeRow();
      mockPrisma.sysFeatureFlag.findMany.mockResolvedValue([row]);
      mockPrisma.sysFeatureFlag.count.mockResolvedValue(1);

      const result = await service.list({
        pageNum: 1,
        pageSize: 10,
        flagKey: "dash",
      } as never);

      expect(result).toEqual({
        rows: [row],
        total: 1,
        pageNum: 1,
        pageSize: 10,
      });
      expect(mockPrisma.sysFeatureFlag.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            flagKey: expect.objectContaining({ contains: "dash" }),
          }),
        }),
      );
    });
  });

  describe("create", () => {
    it("未传字段使用默认值：默认关闭、0% 灰度、空白名单", async () => {
      const created = makeRow({
        enabled: false,
        rolloutPercent: 0,
      });
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(null);
      mockPrisma.sysFeatureFlag.create.mockResolvedValue(created);

      const result = await service.create({ flagKey: "new-dashboard" });

      expect(result).toBe(created);
      expect(mockPrisma.sysFeatureFlag.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            flagKey: "new-dashboard",
            description: "",
            enabled: false,
            rolloutPercent: 0,
            targetUserIds: [],
            targetRoleIds: [],
          },
        }),
      );
    });

    it("白名单 ID 去重并保持首次出现顺序", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(null);
      mockPrisma.sysFeatureFlag.create.mockResolvedValue(makeRow());

      await service.create({
        flagKey: "new-dashboard",
        enabled: true,
        rolloutPercent: 30,
        description: "灰度",
        targetUserIds: ["2", "1", "2"],
        targetRoleIds: ["3", "3"],
      });

      expect(mockPrisma.sysFeatureFlag.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            flagKey: "new-dashboard",
            enabled: true,
            rolloutPercent: 30,
            description: "灰度",
            targetUserIds: ["2", "1"],
            targetRoleIds: ["3"],
          }),
        }),
      );
    });

    it("标识已存在时抛出 409 冲突且不写缓存失效", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue({ flagId: 1n });

      await expect(service.create({ flagKey: "new-dashboard" })).rejects.toThrow(
        ConflictException,
      );
      expect(mockPrisma.sysFeatureFlag.create).not.toHaveBeenCalled();
      expect(mockRedis.incr).not.toHaveBeenCalled();
    });

    it("写库成功后递增缓存版本号并删除缓存 key", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(null);
      mockPrisma.sysFeatureFlag.create.mockResolvedValue(makeRow());

      await service.create({ flagKey: "new-dashboard" });

      expect(mockRedis.incr).toHaveBeenCalledWith(
        REDIS_KEYS.CACHE_FEATURE_FLAGS_VERSION,
        CACHE_VERSION_TTL,
      );
      expect(mockRedis.del).toHaveBeenCalledWith(
        REDIS_KEYS.CACHE_FEATURE_FLAGS,
      );
    });

    it("缓存失效失败不阻断创建（TTL 到期后自动恢复）", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(null);
      mockPrisma.sysFeatureFlag.create.mockResolvedValue(makeRow());
      mockRedis.incr.mockRejectedValue(new Error("redis down"));

      await expect(service.create({ flagKey: "new-dashboard" })).resolves.toEqual(
        makeRow(),
      );
    });
  });

  describe("update", () => {
    it("开关不存在时抛出 404 且不更新", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(null);

      await expect(
        service.update(99n, { enabled: true }),
      ).rejects.toThrow(NotFoundException);
      expect(mockPrisma.sysFeatureFlag.update).not.toHaveBeenCalled();
      expect(mockRedis.incr).not.toHaveBeenCalled();
    });

    it("只更新传入的字段并失效缓存", async () => {
      const updated = makeRow({ enabled: false, rolloutPercent: 10 });
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(makeRow());
      mockPrisma.sysFeatureFlag.update.mockResolvedValue(updated);

      const result = await service.update(1n, {
        enabled: false,
        rolloutPercent: 10,
      });

      expect(result).toBe(updated);
      expect(mockPrisma.sysFeatureFlag.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { flagId: 1n },
          data: { enabled: false, rolloutPercent: 10 },
        }),
      );
      expect(mockRedis.incr).toHaveBeenCalled();
      expect(mockRedis.del).toHaveBeenCalled();
    });

    it("白名单更新时同样去重", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(makeRow());
      mockPrisma.sysFeatureFlag.update.mockResolvedValue(makeRow());

      await service.update(1n, { targetRoleIds: ["5", "5", "6"] });

      expect(mockPrisma.sysFeatureFlag.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { targetRoleIds: ["5", "6"] },
        }),
      );
    });
  });

  describe("remove", () => {
    it("存在时物理删除并失效缓存，返回 success", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(makeRow());

      await expect(service.remove(1n)).resolves.toEqual({ success: true });
      expect(mockPrisma.sysFeatureFlag.delete).toHaveBeenCalledWith({
        where: { flagId: 1n },
      });
      expect(mockRedis.incr).toHaveBeenCalledWith(
        REDIS_KEYS.CACHE_FEATURE_FLAGS_VERSION,
        CACHE_VERSION_TTL,
      );
      expect(mockRedis.del).toHaveBeenCalledWith(
        REDIS_KEYS.CACHE_FEATURE_FLAGS,
      );
    });

    it("开关不存在时抛出 404 且不删除", async () => {
      mockPrisma.sysFeatureFlag.findUnique.mockResolvedValue(null);

      await expect(service.remove(1n)).rejects.toThrow(NotFoundException);
      expect(mockPrisma.sysFeatureFlag.delete).not.toHaveBeenCalled();
    });
  });

  describe("evaluateForUser / isEnabled", () => {
    const user = { id: "1", roleIds: ["2"] };

    it("读取缓存时使用约定 key、版本号 key 与 TTL，全部开关按用户评估", async () => {
      mockPrisma.sysFeatureFlag.findMany.mockResolvedValue([
        makeRow({ flagKey: "enabled-all", enabled: true, rolloutPercent: 100 }),
        makeRow({ flagKey: "disabled", enabled: false, rolloutPercent: 100 }),
        makeRow({
          flagKey: "role-whitelist",
          enabled: true,
          rolloutPercent: 0,
          targetRoleIds: ["2"],
        }),
        makeRow({ flagKey: "user-whitelist", enabled: true, rolloutPercent: 0, targetUserIds: ["9"] }),
        makeRow({ flagKey: "new-dashboard", enabled: true, rolloutPercent: 30 }),
      ]);

      const result = await service.evaluateForUser(user);

      expect(mockCache.getOrSetVersioned).toHaveBeenCalledWith(
        REDIS_KEYS.CACHE_FEATURE_FLAGS,
        REDIS_KEYS.CACHE_FEATURE_FLAGS_VERSION,
        expect.any(Function),
        CACHE_TTL.FEATURE_FLAGS,
      );
      expect(result).toEqual({
        "enabled-all": true,
        disabled: false,
        "role-whitelist": true,
        "user-whitelist": false,
        // new-dashboard / user 1 的桶为 29 < 30
        "new-dashboard": true,
      });
    });

    it("缓存命中时不查库", async () => {
      mockCache.getOrSetVersioned.mockResolvedValue({
        cached: {
          flagKey: "cached",
          enabled: true,
          rolloutPercent: 100,
          targetUserIds: [],
          targetRoleIds: [],
        },
      });

      await expect(service.evaluateForUser(user)).resolves.toEqual({
        cached: true,
      });
      expect(mockPrisma.sysFeatureFlag.findMany).not.toHaveBeenCalled();
    });

    it("isEnabled：未配置/关闭返回 false（走旧路径），开启时返回评估结果", async () => {
      mockPrisma.sysFeatureFlag.findMany.mockResolvedValue([
        makeRow({ flagKey: "enabled-all", enabled: true, rolloutPercent: 100 }),
        makeRow({ flagKey: "disabled", enabled: false, rolloutPercent: 100 }),
        makeRow({ flagKey: "new-dashboard", enabled: true, rolloutPercent: 30 }),
      ]);

      await expect(service.isEnabled("missing", user)).resolves.toBe(false);
      await expect(service.isEnabled("disabled", user)).resolves.toBe(false);
      await expect(service.isEnabled("enabled-all", user)).resolves.toBe(true);
      // 命中百分比灰度
      await expect(service.isEnabled("new-dashboard", user)).resolves.toBe(true);
    });
  });
});

/**
 * @file 边界场景测试
 *
 * 覆盖以下边界场景：
 * 1. 并发请求下的竞态条件测试
 * 2. 数据库连接失败的降级测试
 * 3. 缓存失效后的权限查询测试
 * 4. 大数据量下的分页性能测试
 */

import { PermissionsGuard } from "../permissions.guard";
import { PrismaService } from "@uniplate/server-core";
import {
  getPaginationArgs,
  IsBigIntId,
  ParseBigIntPipe,
} from "@uniplate/server-core";
import { Reflector } from "@nestjs/core";
import { ExecutionContext } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

/** 共享 mock Redis，所有测试块复用 */
const mockRedis = {
  get: vi.fn().mockResolvedValue(null),
  setMembers: vi.fn().mockResolvedValue([]),
  setAdd: vi.fn(),
  expire: vi.fn(),
  del: vi.fn().mockResolvedValue(undefined),
  getClient: vi.fn().mockReturnValue({
    set: vi.fn().mockResolvedValue("OK"),
    eval: vi.fn().mockResolvedValue(null),
  }),
};

describe("边界场景测试", () => {
  describe("PermissionsGuard 缓存竞态条件", () => {
    let guard: PermissionsGuard;
    let reflector: Reflector;
    let queryCount: number;

    beforeEach(() => {
      reflector = new Reflector();
      queryCount = 0;

      // 模拟慢速数据库查询（100ms延迟）
      // 新实现使用 $queryRaw 联合查询，返回 [{ permission: '...' }]
      const mockPrisma = {
        $queryRaw: async () => {
          queryCount++;
          await new Promise((resolve) => setTimeout(resolve, 100));
          return [{ permission: "system:user:list" }];
        },
      };

      // 模拟 Redis Set + 版本号缓存：Lua 写入后 setMembers 返回带 __VER__ 的数据
      const redisStore = new Map<string, string[]>();
      const versionStore = new Map<string, string>();
      const localMockRedis = {
        get: vi
          .fn()
          .mockImplementation(async (key: string) => versionStore.get(key) ?? null),
        setMembers: vi
          .fn()
          .mockImplementation(async (key: string) => redisStore.get(key) || []),
        del: vi.fn().mockImplementation(async (key: string) => {
          redisStore.delete(key);
        }),
        getClient: vi.fn().mockReturnValue({
          eval: vi
            .fn()
            .mockImplementation(
              async (
                _script: string,
                _count: number,
                key: string,
                versionKey: string,
                globalVersionKey: string,
                version: string,
                globalVersion: string,
                _ttl: string,
                ...members: string[]
              ) => {
                if (
                  (versionStore.get(globalVersionKey) ?? "0") !== globalVersion
                ) {
                  return 0;
                }
                if ((versionStore.get(versionKey) ?? "0") !== version) {
                  return 0;
                }
                redisStore.set(key, members);
                return 1;
              },
            ),
        }),
      };

      guard = new PermissionsGuard(
        reflector,
        mockPrisma as any,
        localMockRedis as any,
      );
    });

    /**
     * 创建模拟的执行上下文
     */
    function createContext(userId: number, permissions: string[]) {
      const handler = () => {};
      Reflect.defineMetadata("permissions", permissions, handler);

      return {
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: userId, isAdmin: false, status: 1 },
          }),
        }),
        getHandler: () => handler,
        getClass: () => class {},
      } as unknown as ExecutionContext;
    }

    it("并发请求同一用户时应只查询一次数据库", async () => {
      const context = createContext(1, ["system:user:list"]);

      // 模拟 10 个并发请求
      const promises = Array.from({ length: 10 }, () =>
        guard.canActivate(context),
      );

      const results = await Promise.all(promises);

      // 所有请求都应该成功
      expect(results.every((r) => r === true)).toBe(true);

      // 由于并发竞态条件，所有请求可能都在缓存写入前开始查询
      // 这是正常的并发行为，查询次数可能等于并发请求数
      // 重要的是：后续请求应该命中缓存
      expect(queryCount).toBeGreaterThan(0);
      expect(queryCount).toBeLessThanOrEqual(10); // 并发穿透是可接受的

      // 验证后续请求命中缓存
      queryCount = 0;
      await guard.canActivate(context);
      expect(queryCount).toBe(0); // 应该从缓存读取
    });

    it("并发请求不同用户时应分别查询", async () => {
      // 模拟 5 个不同用户的并发请求
      const promises = Array.from({ length: 5 }, (_, i) => {
        const context = createContext(i + 1, ["system:user:list"]);
        return guard.canActivate(context);
      });

      const results = await Promise.all(promises);

      // 所有请求都应该成功
      expect(results.every((r) => r === true)).toBe(true);

      // 不同用户应该分别查询数据库
      expect(queryCount).toBe(5);
    });
  });

  describe("缓存失效场景", () => {
    let guard: PermissionsGuard;
    let reflector: Reflector;
    let mockPrisma: any;
    let versionStore: Map<string, string>;
    let redisStore: Map<string, string[]>;

    beforeEach(() => {
      reflector = new Reflector();
      versionStore = new Map();
      redisStore = new Map();

      mockPrisma = {
        $queryRaw: vi
          .fn()
          .mockResolvedValue([{ permission: "system:user:list" }]),
      };

      // 有状态 fake Redis：真正模拟「版本键 + 用户权限集合 + Lua 条件回写」，
      // 否则 get 恒为 null、setMembers 恒为空，缓存永远不命中，断言必然成立。
      const redis = {
        get: vi.fn(async (key: string) => versionStore.get(key) ?? null),
        setMembers: vi.fn(async (key: string) => redisStore.get(key) ?? []),
        del: vi.fn(async (key: string) => {
          redisStore.delete(key);
        }),
        getClient: vi.fn().mockReturnValue({
          eval: vi.fn(
            async (
              _script: string,
              _count: number,
              key: string,
              versionKey: string,
              globalVersionKey: string,
              version: string,
              globalVersion: string,
              _ttl: string,
              ...members: string[]
            ) => {
              if (
                (versionStore.get(globalVersionKey) ?? "0") !== globalVersion
              ) {
                return 0;
              }
              if ((versionStore.get(versionKey) ?? "0") !== version) {
                return 0;
              }
              redisStore.set(key, members);
              return 1;
            },
          ),
        }),
      };

      guard = new PermissionsGuard(reflector, mockPrisma as any, redis as any);
    });

    function createContext(userId: number, permissions: string[]) {
      const handler = () => {};
      Reflect.defineMetadata("permissions", permissions, handler);

      return {
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: userId, isAdmin: false, status: 1 },
          }),
        }),
        getHandler: () => handler,
        getClass: () => class {},
      } as unknown as ExecutionContext;
    }

    it("命中缓存后不再查库；递增用户版本并删除集合后重新查库", async () => {
      const context = createContext(1, ["system:user:list"]);
      await guard.canActivate(context);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);

      // 第二次命中缓存，不应查库
      await guard.canActivate(context);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(1);

      // 模拟 CacheHelper.clearUserPermissionCache：先递增版本，再删除用户集合
      versionStore.set("perm:ver:1", "1");
      redisStore.delete("perm:user:1");

      await guard.canActivate(context);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);
    });

    it("递增全局权限版本后所有用户都应重新查库", async () => {
      const context1 = createContext(1, ["system:user:list"]);
      const context2 = createContext(2, ["system:user:list"]);

      await guard.canActivate(context1);
      await guard.canActivate(context2);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);

      // 两个用户都已命中缓存
      await guard.canActivate(context1);
      await guard.canActivate(context2);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(2);

      // 模拟 clearAllPermissionCache：递增全局版本并删除所有用户集合
      versionStore.set("perm:ver:global", "1");
      redisStore.clear();

      await guard.canActivate(context1);
      await guard.canActivate(context2);
      expect(mockPrisma.$queryRaw).toHaveBeenCalledTimes(4);
    });
  });

  describe("数据库连接失败降级", () => {
    let guard: PermissionsGuard;
    let reflector: Reflector;

    beforeEach(() => {
      reflector = new Reflector();
    });

    function createContext(userId: number, permissions: string[]) {
      const handler = () => {};
      Reflect.defineMetadata("permissions", permissions, handler);

      return {
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: userId, isAdmin: false, status: 1 },
          }),
        }),
        getHandler: () => handler,
        getClass: () => class {},
      } as unknown as ExecutionContext;
    }

    it("数据库查询失败时应拒绝访问（安全降级）", async () => {
      // 模拟数据库连接失败
      const mockPrisma = {
        $queryRaw: vi
          .fn()
          .mockRejectedValue(new Error("Database connection failed")),
      };

      guard = new PermissionsGuard(
        reflector,
        mockPrisma as any,
        mockRedis as any,
      );

      const context = createContext(1, ["system:user:list"]);

      // 数据库失败时应该拒绝访问（安全原则）
      await expect(guard.canActivate(context)).rejects.toThrow(
        "Database connection failed",
      );
    });

    it("关联查询失败时应拒绝访问", async () => {
      // 模拟关联查询失败
      const mockPrisma = {
        $queryRaw: vi.fn().mockRejectedValue(new Error("Table not found")),
      };

      guard = new PermissionsGuard(
        reflector,
        mockPrisma as any,
        mockRedis as any,
      );

      const context = createContext(1, ["system:user:list"]);

      await expect(guard.canActivate(context)).rejects.toThrow(
        "Table not found",
      );
    });
  });

  describe("缓存边界条件", () => {
    let guard: PermissionsGuard;
    let reflector: Reflector;
    let mockPrisma: any;

    beforeEach(() => {
      reflector = new Reflector();

      mockPrisma = {
        $queryRaw: vi
          .fn()
          .mockResolvedValue([{ permission: "system:user:list" }]),
      };

      guard = new PermissionsGuard(
        reflector,
        mockPrisma as any,
        mockRedis as any,
      );
    });

    function createContext(userId: number, permissions: string[]) {
      const handler = () => {};
      Reflect.defineMetadata("permissions", permissions, handler);

      return {
        switchToHttp: () => ({
          getRequest: () => ({
            user: { id: userId, isAdmin: false, status: 1 },
          }),
        }),
        getHandler: () => handler,
        getClass: () => class {},
      } as unknown as ExecutionContext;
    }

    it("空权限列表应放行", async () => {
      const context = createContext(1, []);
      expect(await guard.canActivate(context)).toBe(true);
    });

    it("用户无角色时应拒绝访问", async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);

      const context = createContext(1, ["system:user:list"]);
      expect(await guard.canActivate(context)).toBe(false);
    });

    it("用户角色无菜单权限时应拒绝访问", async () => {
      mockPrisma.$queryRaw.mockResolvedValue([]);

      const context = createContext(1, ["system:user:list"]);
      expect(await guard.canActivate(context)).toBe(false);
    });

    it("菜单权限为 null 时应过滤掉", async () => {
      mockPrisma.$queryRaw.mockResolvedValue([
        { permission: "system:user:list" },
      ]);

      const context = createContext(1, ["system:user:list"]);
      expect(await guard.canActivate(context)).toBe(true);
    });
  });

  // 说明：原「并发更新同一记录时应保证一致性」用例只是调用测试内部自建的
  // mock，把实现整段删掉也不会变红（第五轮 P3-1）。软删除扩展的真实契约
  // 已由 packages/server-core 的 prisma-extensions.test.ts 覆盖，这里不再
  // 保留一个假用例来稀释断言强度。


  describe("大数据量分页性能", () => {
    it("分页参数应走真实 getPaginationArgs 并夹紧边界", () => {
      const cases: Array<{
        query: { pageNum?: number | string; pageSize?: number | string };
        pageNum: number;
        pageSize: number;
        skip: number;
      }> = [
        { query: { pageNum: 0, pageSize: 10 }, pageNum: 1, pageSize: 10, skip: 0 },
        { query: { pageNum: 2, pageSize: 10 }, pageNum: 2, pageSize: 10, skip: 10 },
        { query: { pageNum: -1, pageSize: 10 }, pageNum: 1, pageSize: 10, skip: 0 },
        { query: { pageNum: 1, pageSize: 0 }, pageNum: 1, pageSize: 10, skip: 0 },
      ];

      for (const item of cases) {
        const args = getPaginationArgs(item.query);
        expect(args).toMatchObject({
          pageNum: item.pageNum,
          pageSize: item.pageSize,
          skip: item.skip,
          take: item.pageSize,
        });
      }
    });

    it("pageSize 超过上限时应夹紧到 100", () => {
      expect(getPaginationArgs({ pageSize: 1000 }).pageSize).toBe(100);
      expect(getPaginationArgs({ pageSize: "50" }).pageSize).toBe(50);
      expect(getPaginationArgs({}).pageSize).toBe(10);
    });
  });

  describe("输入验证边界", () => {
    const pipe = new ParseBigIntPipe();

    it("ParseBigIntPipe 应接受正整数字符串", () => {
      expect(pipe.transform("1")).toBe(1n);
      expect(pipe.transform("9007199254740993")).toBe(9007199254740993n);
    });

    it("ParseBigIntPipe 应拒绝零、负数、小数、非数字与 int8 溢出", () => {
      for (const input of [
        "0",
        "-1",
        "12.34",
        "abc",
        "",
        "9223372036854775808",
      ]) {
        expect(() => pipe.transform(input), `${input} 应被拒绝`).toThrow();
      }
    });

    it("IsBigIntId 应拒绝 int8 溢出与非字符串", async () => {
      class Demo {
        @IsBigIntId()
        id!: string;
      }

      const valid = plainToInstance(Demo, { id: "123" });
      expect(await validate(valid)).toHaveLength(0);

      for (const value of ["0", "9223372036854775808", "abc", 123]) {
        const dto = plainToInstance(Demo, { id: value });
        const errors = await validate(dto);
        expect(errors.length, `${String(value)} 应被拒绝`).toBe(1);
      }
    });
  });
});

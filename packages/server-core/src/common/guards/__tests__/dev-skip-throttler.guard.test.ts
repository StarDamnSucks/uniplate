/**
 * @file 环境感知限流守卫单元测试
 *
 * 测试 DevSkipThrottlerGuard 根据不同环境变量控制限流行为：
 * - THROTTLE_ENABLED=false 且非生产环境 → 跳过限流
 * - THROTTLE_ENABLED=true 或未设置 → 启用限流
 * - THROTTLE_ENABLED=false 且生产环境 → 忽略设置并启用限流（记录警告）
 */

import {
  DevSkipThrottlerGuard,
  THROTTLER_FALLBACK_STATS,
  THROTTLER_REJECTED_STATS,
} from "../throttler.guard";
import { ThrottlerException, ThrottlerGuard } from "@nestjs/throttler";
import { ExecutionContext } from "@nestjs/common";

describe("DevSkipThrottlerGuard", () => {
  let guard: DevSkipThrottlerGuard;
  const mockContext = {} as ExecutionContext;

  beforeEach(() => {
    // 保存当前环境变量
    vi.stubEnv("NODE_ENV", "development");

    guard = new DevSkipThrottlerGuard(
      { limit: 10, ttl: 60000 } as any,
      {} as any,
      {} as any,
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("THROTTLE_ENABLED=false", () => {
    it("非生产环境应跳过限流", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "false");

      const result = await guard.canActivate(mockContext);

      expect(result).toBe(true);
    });

    it("生产环境应忽略设置并启用限流（调用父类方法）", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "false");
      vi.stubEnv("NODE_ENV", "production");

      // 模拟父类 canActivate 以验证调用
      const superSpy = vi
        .spyOn(ThrottlerGuard.prototype, "canActivate")
        .mockResolvedValue(true);

      const result = await guard.canActivate(mockContext);

      expect(result).toBe(true);
      expect(superSpy).toHaveBeenCalledTimes(1);
      expect(superSpy).toHaveBeenCalledWith(mockContext);
    });
  });

  describe("THROTTLE_ENABLED=true 或未设置", () => {
    it("THROTTLE_ENABLED=true 时应启用限流", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");

      const superSpy = vi
        .spyOn(ThrottlerGuard.prototype, "canActivate")
        .mockResolvedValue(true);

      const result = await guard.canActivate(mockContext);

      expect(result).toBe(true);
      expect(superSpy).toHaveBeenCalledTimes(1);
    });

    it("THROTTLE_ENABLED 未设置时应启用限流", async () => {
      vi.unstubAllEnvs();
      vi.stubEnv("NODE_ENV", "development");
      // THROTTLE_ENABLED 未设置

      const superSpy = vi
        .spyOn(ThrottlerGuard.prototype, "canActivate")
        .mockResolvedValue(true);

      const result = await guard.canActivate(mockContext);

      expect(result).toBe(true);
      expect(superSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe("日志记录", () => {
    it("生产环境禁用限流时应记录警告", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "false");
      vi.stubEnv("NODE_ENV", "production");

      const warnSpy = vi
        .spyOn(guard["logger"], "warn")
        .mockImplementation(() => {});
      const superSpy = vi
        .spyOn(ThrottlerGuard.prototype, "canActivate")
        .mockResolvedValue(true);

      await guard.canActivate(mockContext);

      expect(warnSpy).toHaveBeenCalledWith(
        "THROTTLE_ENABLED=false 在生产环境中被忽略",
      );
    });
  });

  describe("限流存储故障", () => {
    it("Redis 存储异常时应降级放行而不是抛出 500", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 100 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();

      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ ip: "127.0.0.1", headers: {} }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => () => {},
        getClass: () => class {},
      } as any;

      await expect(faultGuard.canActivate(context)).resolves.toBe(true);
    });

    it("降级时应更新可观测统计供指标采集", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 100 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();

      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ ip: "10.0.0.2", headers: {} }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => function probe() {},
        getClass: () => class ProbeController {},
      } as any;
      const totalBefore = THROTTLER_FALLBACK_STATS.total;

      await expect(faultGuard.canActivate(context)).resolves.toBe(true);

      expect(THROTTLER_FALLBACK_STATS.active).toBe(true);
      expect(THROTTLER_FALLBACK_STATS.total).toBe(totalBefore + 1);
      expect(THROTTLER_FALLBACK_STATS.lastFallbackAt).toBeGreaterThan(0);
      expect(THROTTLER_FALLBACK_STATS.entries).toBeGreaterThan(0);
    });

    it("Redis 故障时仍应按进程内计数拦截超限的登录请求", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 2 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();

      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ ip: "10.0.0.1", headers: {} }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => function login() {},
        getClass: () => class AuthController {},
      } as any;

      await expect(faultGuard.canActivate(context)).resolves.toBe(true);
      await expect(faultGuard.canActivate(context)).resolves.toBe(true);
      // 第三次超过进程内上限，必须拒绝而不是继续放行
      await expect(faultGuard.canActivate(context)).rejects.toBeInstanceOf(
        ThrottlerException,
      );
    });

    it("Redis 故障时降级日志应按窗口节流，避免每请求一条", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 100 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();
      const errorSpy = vi
        .spyOn(faultGuard["logger"], "error")
        .mockImplementation(() => {});

      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ ip: "10.0.0.2", headers: {} }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => function login() {},
        getClass: () => class AuthController {},
      } as any;

      await faultGuard.canActivate(context);
      await faultGuard.canActivate(context);

      expect(errorSpy).toHaveBeenCalledTimes(1);
    });

    it("Redis 故障时不同客户端 IP 应各自独立计数", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 1 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();

      const makeContext = (ip: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({ ip, headers: {} }),
            getResponse: () => ({ setHeader: vi.fn() }),
          }),
          getHandler: () => function login() {},
          getClass: () => class AuthController {},
        }) as any;

      await expect(faultGuard.canActivate(makeContext("10.0.0.1"))).resolves.toBe(
        true,
      );
      // 另一个 IP 不应被上一个 IP 的计数牵连
      await expect(faultGuard.canActivate(makeContext("10.0.0.2"))).resolves.toBe(
        true,
      );
      await expect(faultGuard.canActivate(makeContext("10.0.0.1"))).rejects.toBeInstanceOf(
        ThrottlerException,
      );
    });

    it("Redis 故障时进程内兜底也按自定义 getTracker（如 userId）分桶", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        {
          throttlers: [{ ttl: 60000, limit: 1 }],
          getTracker: (req: { ip?: string; user?: { id?: string } }) =>
            req.user?.id ? `user:${req.user.id}` : `ip:${req.ip}`,
        } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();

      const makeUserContext = (ip: string, userId: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({ ip, headers: {}, user: { id: userId } }),
            getResponse: () => ({ setHeader: vi.fn() }),
          }),
          getHandler: () => function list() {},
          getClass: () => class SysUserController {},
        }) as any;

      // 同一出口 IP 的用户 A 用满配额
      await expect(
        faultGuard.canActivate(makeUserContext("10.0.0.1", "1001")),
      ).resolves.toBe(true);
      await expect(
        faultGuard.canActivate(makeUserContext("10.0.0.1", "1001")),
      ).rejects.toBeInstanceOf(ThrottlerException);
      // 同一 IP 的用户 B 与匿名桶都不受牵连
      await expect(
        faultGuard.canActivate(makeUserContext("10.0.0.1", "1002")),
      ).resolves.toBe(true);
      await expect(
        faultGuard.canActivate(makeUserContext("10.0.0.1", "")),
      ).resolves.toBe(true);
    });

    it("活跃客户端不应被大量一次性 tracker 挤出计数表", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const faultGuard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 2 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await faultGuard.onModuleInit();

      const makeContext = (ip: string) =>
        ({
          switchToHttp: () => ({
            getRequest: () => ({ ip, headers: {} }),
            getResponse: () => ({ setHeader: vi.fn() }),
          }),
          getHandler: () => function login() {},
          getClass: () => class AuthController {},
        }) as any;

      // 攻击者先用自己的 IP 打满配额（hits 达到上限 2）
      await expect(faultGuard.canActivate(makeContext("10.0.0.9"))).resolves.toBe(
        true,
      );
      await expect(faultGuard.canActivate(makeContext("10.0.0.9"))).resolves.toBe(
        true,
      );
      // 再制造大量一次性 tracker，试图把上面的计数挤出表（LRU 下不会）
      for (let i = 0; i < 10_500; i += 1) {
        await faultGuard.canActivate(makeContext(`198.51.100.${i % 255}:${i}`));
      }

      await expect(
        faultGuard.canActivate(makeContext("10.0.0.9")),
      ).rejects.toBeInstanceOf(ThrottlerException);
    });
  });

  describe("按路由统计 429 拒绝", () => {
    it("Redis 限流拦截时应按路由模板累计，而不是记录原始路径", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockResolvedValue({
          totalHits: 3,
          timeToExpire: 59,
          isBlocked: true,
          timeToBlockExpire: 60,
        }),
      };
      const guard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 2 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await guard.onModuleInit();

      const totalBefore = THROTTLER_REJECTED_STATS.total;
      const routeBefore = THROTTLER_REJECTED_STATS.byRoute["/sys-users/:id"] ?? 0;
      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            ip: "10.0.0.1",
            headers: {},
            baseUrl: "",
            route: { path: "/sys-users/:id" },
          }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => function findOne() {},
        getClass: () => class SysUserController {},
      } as any;

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ThrottlerException,
      );

      expect(THROTTLER_REJECTED_STATS.total).toBe(totalBefore + 1);
      expect(THROTTLER_REJECTED_STATS.byRoute["/sys-users/:id"]).toBe(
        routeBefore + 1,
      );
      expect(THROTTLER_REJECTED_STATS.byRoute).not.toHaveProperty(
        "/sys-users/123",
      );
    });

    it("进程内兜底拒绝同样计入，并带上前缀 baseUrl", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockRejectedValue(new Error("redis down")),
      };
      const guard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 1 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await guard.onModuleInit();

      const context = {
        switchToHttp: () => ({
          getRequest: () => ({
            ip: "10.0.0.2",
            headers: {},
            baseUrl: "/api",
            route: { path: "/auth/login" },
          }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => function login() {},
        getClass: () => class AuthController {},
      } as any;
      const before = THROTTLER_REJECTED_STATS.byRoute["/api/auth/login"] ?? 0;

      await expect(guard.canActivate(context)).resolves.toBe(true);
      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ThrottlerException,
      );

      expect(THROTTLER_REJECTED_STATS.byRoute["/api/auth/login"]).toBe(
        before + 1,
      );
    });

    it("拿不到路由模板时归入 unmatched，避免原始路径放大标签基数", async () => {
      vi.stubEnv("THROTTLE_ENABLED", "true");
      const storage = {
        increment: vi.fn().mockResolvedValue({
          totalHits: 3,
          timeToExpire: 59,
          isBlocked: true,
          timeToBlockExpire: 60,
        }),
      };
      const guard = new DevSkipThrottlerGuard(
        { throttlers: [{ ttl: 60000, limit: 2 }] } as any,
        storage as any,
        new (require("@nestjs/core").Reflector)(),
      );
      await guard.onModuleInit();

      const context = {
        switchToHttp: () => ({
          getRequest: () => ({ ip: "10.0.0.3", headers: {}, path: "/x/random" }),
          getResponse: () => ({ setHeader: vi.fn() }),
        }),
        getHandler: () => function probe() {},
        getClass: () => class ProbeController {},
      } as any;
      const before = THROTTLER_REJECTED_STATS.byRoute["unmatched"] ?? 0;

      await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
        ThrottlerException,
      );

      expect(THROTTLER_REJECTED_STATS.byRoute["unmatched"]).toBe(before + 1);
      expect(THROTTLER_REJECTED_STATS.byRoute).not.toHaveProperty("/x/random");
    });
  });
});

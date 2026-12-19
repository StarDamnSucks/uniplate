import { CacheHelper } from "../cache-helper";
import { Logger } from "@nestjs/common";

/** 断言 TTL 落在 ±10% 抖动区间内 */
function expectJitteredTtl(actual: number, base: number) {
  expect(actual).toBeGreaterThanOrEqual(Math.round(base * 0.9));
  expect(actual).toBeLessThanOrEqual(Math.round(base * 1.1));
}

describe("CacheHelper", () => {
  let helper: CacheHelper;
  let mockRedis: any;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warnSpy = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    // spy 在同一文件的用例间复用，先清空上一个用例的调用记录
    warnSpy.mockClear();
    logSpy.mockClear();
    mockRedis = {
      get: vi.fn(),
      set: vi.fn(),
      del: vi.fn(),
      incr: vi.fn().mockResolvedValue(1),
      execBatch: vi.fn().mockResolvedValue(undefined),
      getClient: vi.fn().mockReturnValue({
        set: vi.fn().mockResolvedValue("OK"),
        eval: vi.fn().mockResolvedValue(null),
      }),
    };

    helper = new CacheHelper(mockRedis);
  });

  describe("getOrSet", () => {
    it("缓存命中时应直接返回缓存值", async () => {
      mockRedis.get.mockResolvedValue(JSON.stringify({ id: 1, name: "test" }));
      const factory = vi.fn();

      const result = await helper.getOrSet("key", factory, 60);

      expect(result).toEqual({ id: 1, name: "test" });
      expect(mockRedis.get).toHaveBeenCalledWith("key");
      expect(factory).not.toHaveBeenCalled();
      expect(mockRedis.set).not.toHaveBeenCalled();
    });

    it("缓存未命中时应执行 factory 并写入缓存", async () => {
      mockRedis.get.mockResolvedValue(null);
      const factory = vi.fn().mockResolvedValue({ id: 1, name: "test" });

      const result = await helper.getOrSet("key", factory, 60);

      expect(result).toEqual({ id: 1, name: "test" });
      expect(factory).toHaveBeenCalled();
      const [, payload, ttl] = mockRedis.set.mock.calls[0];
      expect(payload).toBe(JSON.stringify({ id: 1, name: "test" }));
      expectJitteredTtl(ttl, 60);
    });

    it("factory 返回 undefined 时不应写入缓存", async () => {
      mockRedis.get.mockResolvedValue(null);
      const factory = vi.fn().mockResolvedValue(undefined);

      const result = await helper.getOrSet("key", factory, 60);

      expect(result).toBeUndefined();
      expect(mockRedis.set).not.toHaveBeenCalled();
    });

    it("不传 TTL 时 set 不带过期时间", async () => {
      mockRedis.get.mockResolvedValue(null);
      const factory = vi.fn().mockResolvedValue("value");

      await helper.getOrSet("key", factory);

      expect(mockRedis.set).toHaveBeenCalledWith("key", '"value"', undefined);
    });

    it("Redis 读取失败时应降级执行 factory", async () => {
      mockRedis.get.mockRejectedValue(new Error("Redis down"));
      const factory = vi.fn().mockResolvedValue("fallback");

      const result = await helper.getOrSet("key", factory, 60);

      expect(result).toBe("fallback");
      expect(factory).toHaveBeenCalled();
      const [, payload, ttl] = mockRedis.set.mock.calls[0];
      expect(payload).toBe('"fallback"');
      expectJitteredTtl(ttl, 60);
    });

    it("factory 抛错时应释放锁并向上抛出", async () => {
      mockRedis.get.mockResolvedValue(null);
      const error = new Error("db down");
      const factory = vi.fn().mockRejectedValue(error);

      await expect(helper.getOrSet("key", factory, 60)).rejects.toBe(error);
      expect(mockRedis.getClient().eval).toHaveBeenCalled();
    });

    it("Redis 写入失败时不应影响返回值", async () => {
      mockRedis.get.mockResolvedValue(null);
      mockRedis.set.mockRejectedValue(new Error("Redis down"));
      const factory = vi.fn().mockResolvedValue("value");

      const result = await helper.getOrSet("key", factory, 60);

      expect(result).toBe("value");
    });

    it("Redis 持续故障时合并日志，恢复后记录一条恢复日志", async () => {
      const connectionError = () => {
        const error: NodeJS.ErrnoException = new Error(
          "connect ECONNREFUSED 127.0.0.1:6379",
        );
        error.code = "ECONNREFUSED";
        return error;
      };
      mockRedis.get.mockRejectedValue(connectionError());
      mockRedis.getClient().set.mockRejectedValue(connectionError());
      const factory = vi.fn().mockResolvedValue("fallback");

      for (let i = 0; i < 100; i++) {
        await helper.getOrSet(`key-${i}`, factory, 60);
      }

      const redisWarns = warnSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("Redis"),
      );
      expect(redisWarns).toHaveLength(1);

      // Redis 恢复：下一次成功读取应输出一条恢复日志
      mockRedis.get.mockResolvedValue(JSON.stringify("cached"));
      await helper.getOrSet("key-recovered", vi.fn(), 60);

      const recovered = logSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("Redis 连接已恢复"),
      );
      expect(recovered).toHaveLength(1);
    });
  });

  describe("getOrSetVersioned", () => {
    /** 模拟原子读取 Lua：返回 [version, raw] */
    function mockVersionedCache(cache: Record<string, string>) {
      mockRedis.getClient().eval.mockImplementation(
        async (
          script: string,
          _numKeys: number,
          key: string,
          versionKey: string,
        ) => {
          // 写入/解锁脚本没有 __cacheVersion，直接返回成功
          if (!script.includes("__cacheVersion")) return 1;
          const version = cache[versionKey] ?? "0";
          const raw = cache[key] ?? "";
          if (!raw) return [version, ""];
          const parsed = JSON.parse(raw) as { __cacheVersion?: string };
          return parsed.__cacheVersion === version
            ? [version, raw]
            : [version, ""];
        },
      );
    }

    it("版本号一致时应命中缓存", async () => {
      mockVersionedCache({
        ver: "5",
        key: JSON.stringify({ __cacheVersion: "5", value: { id: 1 } }),
      });
      const factory = vi.fn();

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 1 });
      expect(factory).not.toHaveBeenCalled();
    });

    it("版本号变化时旧缓存应视为未命中并重新查库", async () => {
      mockVersionedCache({
        ver: "6",
        key: JSON.stringify({ __cacheVersion: "5", value: { id: 1 } }),
      });
      const factory = vi.fn().mockResolvedValue({ id: 2 });

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 2 });
      expect(factory).toHaveBeenCalled();
    });

    it("旧格式（无版本包装）缓存应视为未命中", async () => {
      mockVersionedCache({ ver: "0", key: JSON.stringify({ id: 1 }) });
      const factory = vi.fn().mockResolvedValue({ id: 2 });

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 2 });
      expect(factory).toHaveBeenCalled();
    });

    it("读不到版本号时不应回写缓存，避免失效后的旧值写回", async () => {
      mockRedis.getClient().eval.mockRejectedValue(new Error("Redis down"));
      const factory = vi.fn().mockResolvedValue({ id: 2 });

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 2 });
      expect(factory).toHaveBeenCalled();
      // 只发生了一次失败的读取：既不抢锁也不写缓存
      expect(mockRedis.getClient().eval).toHaveBeenCalledTimes(1);
    });
  });
});

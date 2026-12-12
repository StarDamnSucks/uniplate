import { CacheHelper } from "../cache-helper";
import { Logger } from "@nestjs/common";

describe("CacheHelper", () => {
  let helper: CacheHelper;
  let mockRedis: any;

  beforeEach(() => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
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
      expect(mockRedis.set).toHaveBeenCalledWith(
        "key",
        JSON.stringify({ id: 1, name: "test" }),
        60,
      );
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
      expect(mockRedis.set).toHaveBeenCalledWith("key", '"fallback"', 60);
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
  });

  describe("getOrSetVersioned", () => {
    it("版本号一致时应命中缓存", async () => {
      mockRedis.get.mockImplementation(async (key: string) =>
        key === "ver"
          ? "5"
          : JSON.stringify({ __cacheVersion: "5", value: { id: 1 } }),
      );
      const factory = vi.fn();

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 1 });
      expect(factory).not.toHaveBeenCalled();
    });

    it("版本号变化时旧缓存应视为未命中并重新查库", async () => {
      mockRedis.get.mockImplementation(async (key: string) =>
        key === "ver"
          ? "6"
          : JSON.stringify({ __cacheVersion: "5", value: { id: 1 } }),
      );
      const factory = vi.fn().mockResolvedValue({ id: 2 });

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 2 });
      expect(factory).toHaveBeenCalled();
    });

    it("旧格式（无版本包装）缓存应视为未命中", async () => {
      mockRedis.get.mockImplementation(async (key: string) =>
        key === "ver" ? "0" : JSON.stringify({ id: 1 }),
      );
      const factory = vi.fn().mockResolvedValue({ id: 2 });

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toEqual({ id: 2 });
      expect(factory).toHaveBeenCalled();
    });
  });

  describe("invalidate", () => {
    it("应调用 redis.del 删除缓存", async () => {
      await helper.invalidate("key");
      expect(mockRedis.del).toHaveBeenCalledWith("key");
    });

    it("Redis 删除失败时不应抛出异常", async () => {
      mockRedis.del.mockRejectedValue(new Error("Redis down"));

      await expect(helper.invalidate("key")).resolves.not.toThrow();
    });
  });
});

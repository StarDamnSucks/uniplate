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
      getClient: vi.fn().mockReturnValue({
        set: vi.fn().mockResolvedValue("OK"),
        eval: vi.fn().mockResolvedValue(null),
      }),
    };

    helper = new CacheHelper(mockRedis);
  });

  /** 模拟原子读取 Lua：返回 [version, raw]；写入/解锁脚本返回成功 */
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

  /** 取出「版本号一致才写入」脚本的调用参数 */
  function writeCall(): unknown[] | undefined {
    return mockRedis
      .getClient()
      .eval.mock.calls.find(([script]: [string]) =>
        String(script).includes("redis.call('SET'"),
      );
  }

  describe("getOrSetVersioned", () => {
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

    it("缓存未命中时应执行 factory 并按当前版本写入缓存", async () => {
      mockVersionedCache({ ver: "3" });
      const factory = vi.fn().mockResolvedValue({ id: 1, name: "test" });

      await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(factory).toHaveBeenCalled();
      const call = writeCall();
      expect(call?.[4]).toBe("3");
      expect(JSON.parse(call?.[5] as string)).toEqual({
        __cacheVersion: "3",
        value: { id: 1, name: "test" },
      });
      expectJitteredTtl(Number(call?.[6]), 60);
    });

    it("factory 返回 undefined 时不应写入缓存", async () => {
      mockVersionedCache({ ver: "0" });
      const factory = vi.fn().mockResolvedValue(undefined);

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toBeUndefined();
      expect(writeCall()).toBeUndefined();
    });

    it("不传 TTL 时写入脚本不带过期时间", async () => {
      mockVersionedCache({ ver: "0" });
      const factory = vi.fn().mockResolvedValue("value");

      await helper.getOrSetVersioned("key", "ver", factory);

      expect(writeCall()?.[6]).toBe("");
    });

    it("factory 抛错时应释放锁并向上抛出", async () => {
      mockVersionedCache({ ver: "0" });
      const error = new Error("db down");
      const factory = vi.fn().mockRejectedValue(error);

      await expect(
        helper.getOrSetVersioned("key", "ver", factory, 60),
      ).rejects.toBe(error);
      // 释放锁同样走 Lua，确认异常路径没有把锁留到 TTL
      const unlock = mockRedis
        .getClient()
        .eval.mock.calls.find(([script]: [string]) =>
          String(script).includes('redis.call("del"'),
        );
      expect(unlock).toBeDefined();
    });

    it("Redis 写入失败时不应影响返回值", async () => {
      mockRedis.getClient().eval.mockImplementation(async (script: string) => {
        if (String(script).includes("__cacheVersion")) return ["0", ""];
        throw new Error("Redis down");
      });
      const factory = vi.fn().mockResolvedValue("value");

      const result = await helper.getOrSetVersioned("key", "ver", factory, 60);

      expect(result).toBe("value");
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

    it("Redis 持续故障时合并日志，恢复后记录一条恢复日志", async () => {
      const connectionError = () => {
        const error: NodeJS.ErrnoException = new Error(
          "connect ECONNREFUSED 127.0.0.1:6379",
        );
        error.code = "ECONNREFUSED";
        return error;
      };
      mockRedis.getClient().eval.mockRejectedValue(connectionError());
      const factory = vi.fn().mockResolvedValue("fallback");

      for (let i = 0; i < 100; i++) {
        await helper.getOrSetVersioned(`key-${i}`, "ver", factory, 60);
      }

      const redisWarns = warnSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("Redis"),
      );
      expect(redisWarns).toHaveLength(1);

      // Redis 恢复：下一次成功读取应输出一条恢复日志
      mockRedis.getClient().eval.mockResolvedValue(["0", ""]);
      await helper.getOrSetVersioned("key-recovered", "ver", vi.fn(), 60);

      const recovered = logSpy.mock.calls.filter((call: unknown[]) =>
        String(call[0]).includes("Redis 连接已恢复"),
      );
      expect(recovered).toHaveLength(1);
    });
  });
});

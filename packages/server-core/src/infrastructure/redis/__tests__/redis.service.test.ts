import {
  notifyRedisCommand,
  RedisService,
  registerRedisCommandObserver,
} from "../redis.service";

describe("RedisService", () => {
  let service: RedisService;
  let mockClient: any;

  beforeEach(() => {
    mockClient = {
      set: vi.fn(),
      get: vi.fn(),
      del: vi.fn(),
      exists: vi.fn(),
      expire: vi.fn(),
      ttl: vi.fn(),
      incr: vi.fn(),
      eval: vi.fn(),
      sadd: vi.fn(),
      smembers: vi.fn(),
      hset: vi.fn(),
      hget: vi.fn(),
      info: vi.fn(),
      slowlog: vi.fn(),
      ping: vi.fn().mockResolvedValue("PONG"),
      quit: vi.fn(),
      on: vi.fn(),
    };

    service = new RedisService();
    (service as any).client = mockClient;
  });

  it("getClient 应在 onModuleInit 之前惰性初始化客户端", () => {
    const service = new RedisService();
    const fakeClient = { on: vi.fn(), quit: vi.fn() } as any;
    const createSpy = vi
      .spyOn(service as any, "createClient")
      .mockReturnValue(fakeClient);

    expect(service.getClient()).toBe(fakeClient);
    expect(createSpy).toHaveBeenCalledTimes(1);

    expect(service.getClient()).toBe(fakeClient);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("onModuleInit 与 getClient 应复用同一客户端", () => {
    const service = new RedisService();
    const fakeClient = { on: vi.fn(), quit: vi.fn() } as any;
    const createSpy = vi
      .spyOn(service as any, "createClient")
      .mockReturnValue(fakeClient);

    service.onModuleInit();
    expect(service.getClient()).toBe(fakeClient);
    expect(createSpy).toHaveBeenCalledTimes(1);
  });

  it("set 应调用 client.set", async () => {
    await service.set("key", "value");
    expect(mockClient.set).toHaveBeenCalledWith("key", "value");
  });

  it("set 带 TTL 应调用 client.set EX", async () => {
    await service.set("key", "value", 60);
    expect(mockClient.set).toHaveBeenCalledWith("key", "value", "EX", 60);
  });

  it("set 的 TTL 为 0 或负数时应视为不过期，而不是 SET EX 0", async () => {
    await service.set("key", "value", 0);
    expect(mockClient.set).toHaveBeenLastCalledWith("key", "value");

    await service.set("key", "value", -1);
    expect(mockClient.set).toHaveBeenLastCalledWith("key", "value");
  });

  it("setIfAbsent 应使用 SET NX EX 并返回是否抢占成功", async () => {
    mockClient.set.mockResolvedValueOnce("OK").mockResolvedValueOnce(null);

    await expect(service.setIfAbsent("key", "value", 60)).resolves.toBe(true);
    expect(mockClient.set).toHaveBeenLastCalledWith(
      "key",
      "value",
      "EX",
      60,
      "NX",
    );
    await expect(service.setIfAbsent("key", "value", 60)).resolves.toBe(false);
  });

  it("compareAndSet 应只在当前值等于预期时原子替换并设置 TTL", async () => {
    mockClient.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(
      service.compareAndSet("key", "old", "new", 86_400),
    ).resolves.toBe(true);
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('GET', KEYS[1]) == ARGV[1]"),
      1,
      "key",
      "old",
      "new",
      "86400",
    );
    await expect(
      service.compareAndSet("key", "old", "new", 86_400),
    ).resolves.toBe(false);
  });

  it("compareAndDelete 应只在当前值等于预期时删除", async () => {
    mockClient.eval.mockResolvedValueOnce(1).mockResolvedValueOnce(0);

    await expect(service.compareAndDelete("key", "expected")).resolves.toBe(
      true,
    );
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("redis.call('DEL', KEYS[1])"),
      1,
      "key",
      "expected",
    );
    await expect(service.compareAndDelete("key", "expected")).resolves.toBe(
      false,
    );
  });

  it("get 应调用 client.get", async () => {
    mockClient.get.mockResolvedValue("value");
    const result = await service.get("key");
    expect(result).toBe("value");
  });

  it("exists 应返回布尔值", async () => {
    mockClient.exists.mockResolvedValue(1);
    expect(await service.exists("key")).toBe(true);

    mockClient.exists.mockResolvedValue(0);
    expect(await service.exists("key")).toBe(false);
  });

  it("info 应透传 section 并返回原始文本", async () => {
    mockClient.info.mockResolvedValue("used_memory:42\r\n");

    await expect(service.info()).resolves.toBe("used_memory:42\r\n");
    expect(mockClient.info).toHaveBeenCalledWith();

    await service.info("memory");
    expect(mockClient.info).toHaveBeenLastCalledWith("memory");
  });

  it("slowlogLength 应把 SLOWLOG LEN 的结果转为数字", async () => {
    mockClient.slowlog.mockResolvedValue("3");

    await expect(service.slowlogLength()).resolves.toBe(3);
    expect(mockClient.slowlog).toHaveBeenCalledWith("LEN");
  });

  it("ping 应调用 client.ping 并返回结果", async () => {
    await expect(service.ping()).resolves.toBe("PONG");
    expect(mockClient.ping).toHaveBeenCalledTimes(1);
  });

  it("命令观测器应收到固定命令名与耗时，注销后不再通知", async () => {
    const observed: Array<[string, number]> = [];
    const off = registerRedisCommandObserver((command, duration) => {
      observed.push([command, duration]);
    });
    try {
      mockClient.get.mockResolvedValue("value");
      await service.get("key");
      await service.ping();
      await service.set("key", "value", 60);
    } finally {
      off();
    }

    expect(observed.map(([command]) => command)).toEqual([
      "get",
      "ping",
      "set",
    ]);
    for (const [, duration] of observed) {
      expect(Number.isFinite(duration)).toBe(true);
      expect(duration).toBeGreaterThanOrEqual(0);
    }

    mockClient.get.mockResolvedValue("value");
    await service.get("key");
    expect(observed).toHaveLength(3);
  });

  it("evalLua 应以单次 EVAL 执行脚本、展开 KEYS/ARGV 并通知 eval 观测器", async () => {
    mockClient.eval.mockResolvedValue(["raw"]);
    const observed: string[] = [];
    const off = registerRedisCommandObserver((command) => {
      observed.push(command);
    });
    try {
      await expect(
        service.evalLua("return 1", ["k1", "k2"], ["a", 1]),
      ).resolves.toEqual(["raw"]);
    } finally {
      off();
    }

    expect(mockClient.eval).toHaveBeenCalledTimes(1);
    expect(mockClient.eval).toHaveBeenCalledWith(
      "return 1",
      2,
      "k1",
      "k2",
      "a",
      1,
    );
    expect(observed).toEqual(["eval"]);
  });

  it("观测器异常不应影响 Redis 命令结果，非法耗时归一为 0", async () => {
    const received: Array<[string, number]> = [];
    const warnSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const offBad = registerRedisCommandObserver(() => {
      throw new Error("observer failed");
    });
    const offGood = registerRedisCommandObserver((command, duration) => {
      received.push([command, duration]);
    });
    try {
      mockClient.get.mockResolvedValue("value");
      await expect(service.get("key")).resolves.toBe("value");
      notifyRedisCommand("get", Number.NaN);
      notifyRedisCommand("get", -1);
    } finally {
      offBad();
      offGood();
      warnSpy.mockRestore();
    }

    expect(received[0]?.[0]).toBe("get");
    expect(received[0]?.[1]).toBeGreaterThanOrEqual(0);
    expect(received.slice(1)).toEqual([
      ["get", 0],
      ["get", 0],
    ]);
  });

  it("incr 带 TTL 应使用 Lua 脚本原子递增并设置过期", async () => {
    mockClient.eval.mockResolvedValue(1);
    const result = await service.incr("key", 60);
    expect(result).toBe(1);
    expect(mockClient.eval).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      1,
      "key",
      "60",
    );
    expect(mockClient.incr).not.toHaveBeenCalled();
  });

  it("incr 非首次递增使用 Lua 脚本由脚本内部控制过期", async () => {
    mockClient.eval.mockResolvedValue(2);
    const result = await service.incr("key", 60);
    expect(result).toBe(2);
    expect(mockClient.eval).toHaveBeenCalled();
    expect(mockClient.incr).not.toHaveBeenCalled();
  });

  it("execBatch 应把 INCR/DEL 合并到一次 pipeline", async () => {
    const pipeline = {
      eval: vi.fn().mockReturnThis(),
      incr: vi.fn().mockReturnThis(),
      del: vi.fn().mockReturnThis(),
      exec: vi.fn().mockResolvedValue([
        [null, 1],
        [null, 1],
        [null, 1],
      ]),
    };
    mockClient.pipeline = vi.fn().mockReturnValue(pipeline);

    await service.execBatch([
      { op: "incr", key: "perm:ver:1", ttl: 60 },
      { op: "incr", key: "perm:ver:2" },
      { op: "del", key: "perm:user:1" },
    ]);

    expect(mockClient.pipeline).toHaveBeenCalledTimes(1);
    expect(pipeline.eval).toHaveBeenCalledWith(
      expect.stringContaining("INCR"),
      1,
      "perm:ver:1",
      "60",
    );
    expect(pipeline.incr).toHaveBeenCalledWith("perm:ver:2");
    expect(pipeline.del).toHaveBeenCalledWith("perm:user:1");
    expect(pipeline.exec).toHaveBeenCalledTimes(1);
  });

  it("execBatch 空命令列表不应创建 pipeline", async () => {
    mockClient.pipeline = vi.fn();
    await service.execBatch([]);
    expect(mockClient.pipeline).not.toHaveBeenCalled();
  });

  it("execBatch 应抛出首个失败命令的错误", async () => {
    const boom = new Error("redis down");
    const pipeline = {
      eval: vi.fn().mockReturnThis(),
      incr: vi.fn().mockReturnThis(),
      del: vi.fn().mockReturnThis(),
      exec: vi
        .fn()
        .mockResolvedValue([
          [null, 1],
          [boom, null],
        ]),
    };
    mockClient.pipeline = vi.fn().mockReturnValue(pipeline);

    await expect(
      service.execBatch([{ op: "del", key: "a" }, { op: "del", key: "b" }]),
    ).rejects.toThrow("redis down");
  });

  it("execBatch 应按固定分片大小拆分并顺序执行 pipeline", async () => {
    const events: string[] = [];
    let shard = 0;
    mockClient.pipeline = vi.fn(() => {
      const id = ++shard;
      return {
        del: vi.fn().mockReturnThis(),
        exec: vi.fn(async () => {
          events.push(`start-${id}`);
          // 让出事件循环：若分片被并发调度，会先出现下一个 start
          await new Promise((resolve) => setTimeout(resolve, 1));
          events.push(`end-${id}`);
          return [[null, 1]];
        }),
      };
    });

    const commands = Array.from({ length: 1500 }, (_, i) => ({
      op: "del" as const,
      key: `k${i}`,
    }));
    await service.execBatch(commands);

    expect(mockClient.pipeline).toHaveBeenCalledTimes(3);
    expect(events).toEqual([
      "start-1",
      "end-1",
      "start-2",
      "end-2",
      "start-3",
      "end-3",
    ]);
  });

  it("execBatch 某个分片失败时应抛出该分片错误并停止后续分片", async () => {
    const boom = new Error("shard 2 failed");
    const pipelines = [1, 2, 3].map((id) => ({
      del: vi.fn().mockReturnThis(),
      exec: vi
        .fn()
        .mockResolvedValue(id === 2 ? [[boom, null]] : [[null, 1]]),
    }));
    let index = 0;
    mockClient.pipeline = vi.fn(() => pipelines[index++]);

    const commands = Array.from({ length: 1500 }, (_, i) => ({
      op: "del" as const,
      key: `k${i}`,
    }));

    await expect(service.execBatch(commands)).rejects.toThrow("shard 2 failed");
    expect(mockClient.pipeline).toHaveBeenCalledTimes(2);
  });

  it("setMembers 应调用 client.smembers", async () => {
    mockClient.smembers.mockResolvedValue(["a", "b"]);
    const result = await service.setMembers("key");
    expect(result).toEqual(["a", "b"]);
  });
});

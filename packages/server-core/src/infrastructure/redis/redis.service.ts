import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from "@nestjs/common";
import Redis from "ioredis";

/** Redis 命令耗时观测回调（命令名 + 耗时秒） */
export type RedisCommandObserver = (
  command: string,
  durationSeconds: number,
) => void;

/** 跨包注册的 Redis 命令观测器（admin-api 的指标服务读取） */
const redisCommandObservers = new Set<RedisCommandObserver>();

/**
 * 注册 Redis 命令观测器
 *
 * 供 admin-api 指标服务注册，包之间不直接依赖 prom-client；返回注销函数。
 *
 * @param observer - 命令完成（成功或失败）时回调
 * @returns 注销函数
 */
export function registerRedisCommandObserver(
  observer: RedisCommandObserver,
): () => void {
  redisCommandObservers.add(observer);
  return () => {
    redisCommandObservers.delete(observer);
  };
}

/**
 * 通知全部已注册的 Redis 命令观测器
 *
 * 命令名必须来自 RedisService 内部的固定白名单，不能使用用户输入；
 * 单个观测器异常不影响命令结果。
 *
 * @param command - 命令名标签
 * @param durationSeconds - 命令往返耗时（秒）
 */
export function notifyRedisCommand(
  command: string,
  durationSeconds: number,
): void {
  const safeDuration =
    Number.isFinite(durationSeconds) && durationSeconds >= 0
      ? durationSeconds
      : 0;
  for (const observer of redisCommandObservers) {
    try {
      observer(command, safeDuration);
    } catch {
      // 指标观测失败不影响 Redis 命令结果
    }
  }
}

/**
 * INCR + 首次设置过期的原子脚本
 *
 * 只有计数从 0 变 1 时设置 EXPIRE，避免每次递增都重置 TTL。
 */
const INCR_WITH_TTL_LUA = `local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count`;

/**
 * 仅当当前值与预期完全一致时替换并重设 TTL 的原子脚本
 *
 * 用于幂等响应回写：只有仍持有原占位值的请求才能把 processing 改成 completed，
 * 避免过期后覆盖其他请求新写入的占位/结果。
 */
const COMPARE_AND_SET_LUA = `if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  return 1
end
return 0`;

/** 仅当当前值与预期完全一致时删除的原子脚本（幂等占位释放） */
const COMPARE_AND_DELETE_LUA = `if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

/** execBatch 支持的单条命令 */
export type RedisBatchCommand =
  | { op: "incr"; key: string; ttl?: number }
  | { op: "del"; key: string };

/**
 * Redis 服务
 *
 * 封装 ioredis 基础操作，提供统一的 Redis 访问接口。
 * 支持字符串、集合、哈希等数据结构操作。
 *
 * 重连策略：指数退避 + 随机抖动，避免多实例同时重连导致 Redis 雪崩
 * - 基础延迟：500ms，每次翻倍，最大 2s
 * - 随机抖动：±50%，防止惊群效应
 * - 超过 50 次后仍以 2s 间隔持续重试（不放弃，避免 Redis 恢复后永久断连）
 *
 * 说明：保留离线队列（enableOfflineQueue 默认 true），否则应用启动瞬间
 * 尚未 connected 时，限流/缓存命令会直接抛 "Stream isn't writeable"。
 * 通过 maxRetriesPerRequest=1 + 较短的重连上限，让故障时命令在秒级失败，
 * 而不是默认配置下的数十秒挂起。
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client!: Redis; // 首次 getClient()/onModuleInit 时惰性初始化
  private reconnectCount = 0;
  private static readonly MAX_RECONNECT_ATTEMPTS = 50;
  private static readonly BASE_DELAY_MS = 500;
  private static readonly MAX_DELAY_MS = 2_000;
  /** 单个 pipeline 的命令上限，避免单次发送上万条命令占满连接缓冲 */
  private static readonly BATCH_CHUNK_SIZE = 500;

  onModuleInit() {
    // 提前建立连接；若 ThrottlerModule 已通过 getClient() 触发惰性创建，则复用同一实例
    this.ensureClient();
  }

  /**
   * 惰性创建客户端
   *
   * ThrottlerModule.forRootAsync 的工厂会在 onModuleInit 之前调用 getClient()，
   * 因此不能把初始化放在生命周期钩子里，否则限流存储会拿到 undefined
   * 并悄悄新建一个指向 localhost 的默认连接。
   */
  private ensureClient(): Redis {
    if (!this.client) {
      this.client = this.createClient();
    }
    return this.client;
  }

  private createClient(): Redis {
    const redisUrl = process.env["REDIS_URL"] || "redis://localhost:6379";
    const client = new Redis(redisUrl, {
      retryStrategy: (times: number) => {
        this.reconnectCount = times;
        if (times > RedisService.MAX_RECONNECT_ATTEMPTS) {
          // 不再放弃重连，否则 Redis 恢复后应用会永久失去缓存能力
          if (times % 10 === 0) {
            this.logger.error(
              `Redis 重连失败已达 ${times} 次，继续以 2s 间隔重试`,
            );
          }
          return RedisService.MAX_DELAY_MS;
        }
        // 指数退避：500ms, 1s, 2s, 4s, ... 最大 2s
        const delay = Math.min(
          RedisService.BASE_DELAY_MS * Math.pow(2, times - 1),
          RedisService.MAX_DELAY_MS,
        );
        // 添加 ±50% 随机抖动，防止多实例同时重连
        const jitter = delay * (0.5 + Math.random());
        this.logger.warn(
          `Redis 重连第 ${times} 次，${Math.round(jitter)}ms 后重试`,
        );
        return Math.round(jitter);
      },
      maxRetriesPerRequest: 1, // 单次请求最多重试 1 次，故障时快速失败
      connectTimeout: 2_000,
    });

    client.on("connect", () => {
      if (this.reconnectCount > 0) {
        this.logger.log(`Redis 重连成功（第 ${this.reconnectCount} 次后）`);
      } else {
        this.logger.log("Redis 连接成功");
      }
      this.reconnectCount = 0;
    });

    client.on("error", (err) => {
      // 仅在非重连期间记录错误，避免日志刷屏
      if (this.reconnectCount === 0) {
        this.logger.error("Redis 连接错误", err.message);
      }
    });

    return client;
  }

  async onModuleDestroy() {
    try {
      await this.client?.quit();
    } catch {
      // 连接已断开/正在重连时 quit 可能抛错，关闭流程不应因此失败
      this.client?.disconnect();
    }
  }

  /** 获取原始 Redis 客户端（用于 throttler 集成和 Lua 脚本） */
  getClient(): Redis {
    return this.ensureClient();
  }

  /**
   * 执行一次 Lua 脚本
   *
   * 脚本在 Redis 内原子执行，只消耗一次网络往返；用于合并多个互相依赖
   * 的读操作（如版本号 + 缓存值）。命令耗时计入 `eval` 观测标签。
   *
   * @param script - Lua 脚本
   * @param keys - KEYS 数组（自动展开并传入 numkeys）
   * @param args - ARGV 数组
   * @returns 脚本原始返回值（类型由调用方的脚本约定）
   */
  async evalLua<T = unknown>(
    script: string,
    keys: string[],
    args: Array<string | number> = [],
  ): Promise<T> {
    return this.timed("eval", () =>
      this.ensureClient().eval(script, keys.length, ...keys, ...args),
    ) as Promise<T>;
  }

  /**
   * 读取 INFO 原始文本
   *
   * 供 /metrics 采集内存、错误、持久化等运行指标；只解析白名单字段，
   * 不把原始文本输出到日志或响应。
   *
   * @param section - 可选 section（如 memory、stats）；不传返回默认集合
   */
  async info(section?: string): Promise<string> {
    const client = this.ensureClient();
    return section ? client.info(section) : client.info();
  }

  /** 慢日志当前条数（SLOWLOG LEN），用于运行指标 */
  async slowlogLength(): Promise<number> {
    return Number(await this.ensureClient().slowlog("LEN"));
  }

  /**
   * 测量 Redis 连通性（供 /metrics 抓取时计算 ping 延迟）
   *
   * @returns PING 成功时的 "PONG"
   */
  async ping(): Promise<string> {
    return this.timed("ping", () => this.ensureClient().ping());
  }

  /**
   * 计时执行一条 Redis 命令
   *
   * 命令名由调用方传入固定白名单字面量；没有观测器时直接执行，无计时开销。
   */
  private async timed<T>(command: string, run: () => Promise<T>): Promise<T> {
    if (redisCommandObservers.size === 0) return run();
    const started = process.hrtime.bigint();
    try {
      return await run();
    } finally {
      const durationSeconds =
        Number(process.hrtime.bigint() - started) / 1_000_000_000;
      notifyRedisCommand(command, durationSeconds);
    }
  }

  // ─── 基础操作 ───

  /** 设置值（支持 TTL） */
  async set(key: string, value: string, ttl?: number): Promise<void> {
    await this.timed("set", async () => {
      // ttl 为 0/负数时视为不过期：SET EX 0 会被 Redis 拒绝，而负数更会直接报错
      if (ttl !== undefined && ttl > 0) {
        await this.ensureClient().set(key, value, "EX", ttl);
      } else {
        await this.ensureClient().set(key, value);
      }
    });
  }

  /** 获取值 */
  async get(key: string): Promise<string | null> {
    return this.timed("get", () => this.ensureClient().get(key));
  }

  /** 删除 */
  async del(key: string): Promise<void> {
    await this.timed("del", async () => {
      await this.ensureClient().del(key);
    });
  }

  /** 判断存在 */
  async exists(key: string): Promise<boolean> {
    const result = await this.timed("exists", () =>
      this.ensureClient().exists(key),
    );
    return result === 1;
  }

  /** 设置过期时间 */
  async expire(key: string, seconds: number): Promise<void> {
    await this.timed("expire", async () => {
      await this.ensureClient().expire(key, seconds);
    });
  }

  /** 获取剩余 TTL（秒） */
  async ttl(key: string): Promise<number> {
    return this.timed("ttl", () => this.ensureClient().ttl(key));
  }

  /**
   * 仅当 key 不存在时写入并设置 TTL（SET NX EX），返回是否抢占成功
   *
   * 用于幂等键处理中占位与一次性任务抢占：已有值时不覆盖、不续期。
   *
   * @param key - Redis key
   * @param value - 待写入的完整字符串值
   * @param ttlSeconds - 过期秒数（正数）
   * @returns true 表示本次写入成功
   */
  async setIfAbsent(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    return this.timed("setIfAbsent", async () => {
      const result = await this.ensureClient().set(
        key,
        value,
        "EX",
        ttlSeconds,
        "NX",
      );
      return result === "OK";
    });
  }

  /**
   * 仅当当前值与预期完全一致时原子替换并重设 TTL
   *
   * @param key - Redis key
   * @param expected - 期望的当前原始值
   * @param value - 新值
   * @param ttlSeconds - 新值的过期秒数（正数）
   * @returns true 表示替换成功；当前值不一致或 key 不存在返回 false
   */
  async compareAndSet(
    key: string,
    expected: string,
    value: string,
    ttlSeconds: number,
  ): Promise<boolean> {
    return this.timed("compareAndSet", async () => {
      const result = await this.ensureClient().eval(
        COMPARE_AND_SET_LUA,
        1,
        key,
        expected,
        value,
        String(ttlSeconds),
      );
      return Number(result) === 1;
    });
  }

  /**
   * 仅当当前值与预期完全一致时原子删除
   *
   * @param key - Redis key
   * @param expected - 期望的当前原始值
   * @returns true 表示删除成功；当前值不一致或 key 不存在返回 false
   */
  async compareAndDelete(key: string, expected: string): Promise<boolean> {
    return this.timed("compareAndDelete", async () => {
      const result = await this.ensureClient().eval(
        COMPARE_AND_DELETE_LUA,
        1,
        key,
        expected,
      );
      return Number(result) === 1;
    });
  }

  // ─── 原子操作 ───

  /**
   * 原子自增（用于限流计数）
   *
   * 使用 INCR + EXPIRE NX 组合避免竞态条件：
   * EXPIRE NX 仅在 key 没有 TTL 时设置，确保不会覆盖已有的过期时间
   */
  async incr(key: string, ttl?: number): Promise<number> {
    return this.timed("incr", async () => {
      // H7: 使用 Lua 脚本保证 INCR + EXPIRE 的原子性，避免竞态条件
      if (ttl) {
        const result = (await this.ensureClient().eval(
          INCR_WITH_TTL_LUA,
          1,
          key,
          String(ttl),
        )) as number;
        return result;
      }
      return this.ensureClient().incr(key);
    });
  }

  /**
   * 批量执行 INCR/DEL（按分片顺序执行 pipeline）
   *
   * 用于「按用户批量失效权限缓存」这类 N 用户 × 3 条命令的场景：
   * 逐条 await 需要 4N 次往返，5000 个用户会长时间阻塞请求。
   * 命令按 {@link RedisService.BATCH_CHUNK_SIZE} 分片，每片一次 pipeline 往返，
   * 避免单次发送上万条命令占满连接输出缓冲和事件循环。
   *
   * @param commands - 待执行命令列表；空数组直接返回
   * @throws 首个失败分片中首个失败的 Redis 命令错误（调用方自行降级）
   */
  async execBatch(commands: RedisBatchCommand[]): Promise<void> {
    if (commands.length === 0) return;

    await this.timed("execBatch", async () => {
      for (
        let offset = 0;
        offset < commands.length;
        offset += RedisService.BATCH_CHUNK_SIZE
      ) {
        const chunk = commands.slice(
          offset,
          offset + RedisService.BATCH_CHUNK_SIZE,
        );
        const pipeline = this.ensureClient().pipeline();
        for (const command of chunk) {
          if (command.op === "incr") {
            if (command.ttl) {
              pipeline.eval(
                INCR_WITH_TTL_LUA,
                1,
                command.key,
                String(command.ttl),
              );
            } else {
              pipeline.incr(command.key);
            }
          } else {
            pipeline.del(command.key);
          }
        }

        // ioredis pipeline.exec() 返回 [[err, result], ...]，错误不抛出
        const results = await pipeline.exec();
        const failure = results?.find(([error]) => error);
        if (failure?.[0]) throw failure[0];
      }
    });
  }

  // ─── Set 操作 ───

  /** 获取集合所有成员（权限缓存按用户读取） */
  async setMembers(key: string): Promise<string[]> {
    return this.timed("setMembers", () => this.ensureClient().smembers(key));
  }
}

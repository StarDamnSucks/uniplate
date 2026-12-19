/**
 * @file seed 缓存失效
 *
 * 与 server-core 共用 `@uniplate/contracts/server` 的 Redis key 契约，
 * 避免 seed 手抄字符串后与业务侧漂移。
 */
import {
  REDIS_KEYS,
  REDIS_KEY_PATTERNS,
  isCacheLockKey,
} from "@uniplate/contracts/server";
import Redis from "ioredis";

/** seed 缓存失效计划（纯函数，便于断言 key 顺序与集合） */
export function buildSeedCachePlan() {
  return {
    /** 先递增版本号，阻止旧值回写 */
    incr: [
      REDIS_KEYS.CACHE_MENUS_VERSION,
      REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
      REDIS_KEYS.CACHE_DEPTS_VERSION,
    ],
    /** 再删除固定缓存 */
    del: [REDIS_KEYS.CACHE_MENUS_TREE, REDIS_KEYS.CACHE_MENUS_ALL],
    /** 版本键只递增不删除 */
    versionPatterns: [
      REDIS_KEY_PATTERNS.PERM_VERSION,
      REDIS_KEY_PATTERNS.USER_STATUS_VERSION,
    ],
    /** 普通缓存按模式删除 */
    deletePatterns: [
      REDIS_KEY_PATTERNS.PERM_USER,
      REDIS_KEY_PATTERNS.DATA_SCOPE,
      REDIS_KEY_PATTERNS.DEPTS_FLAT,
      REDIS_KEY_PATTERNS.DEPT_NAME,
      REDIS_KEY_PATTERNS.USER_STATUS,
    ],
  } as const;
}

/** 测试可注入的最小 Redis 客户端 */
export type SeedCacheClient = Pick<
  Redis,
  "connect" | "incr" | "del" | "disconnect" | "scanStream"
>;

/**
 * seed 提交后清理菜单/权限/数据范围/用户状态缓存
 *
 * 先递增版本号再删除，避免并发请求把旧值回写。
 *
 * @param redisUrl - Redis 连接串
 * @param client - 可注入的客户端（测试用）
 */
export async function invalidateSeedCaches(
  redisUrl = process.env["REDIS_URL"] ?? "redis://localhost:6379",
  client: SeedCacheClient = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  }),
): Promise<void> {
  const plan = buildSeedCachePlan();
  let redisConnected = false;
  try {
    await client.connect();
    redisConnected = true;

    for (const key of plan.incr) {
      await client.incr(key);
    }
    await client.del(...plan.del);

    for (const pattern of plan.versionPatterns) {
      const versionStream: AsyncIterable<string[]> = client.scanStream({
        match: pattern,
        count: 100,
      });
      for await (const keys of versionStream) {
        for (const key of keys) {
          await client.incr(key);
        }
      }
    }

    for (const pattern of plan.deletePatterns) {
      const stream: AsyncIterable<string[]> = client.scanStream({
        match: pattern,
        count: 100,
      });
      for await (const keys of stream) {
        // 锁 key 同样匹配前缀模式：删掉并发回填持有的锁会破坏互斥
        const deletable = keys.filter((key: string) => !isCacheLockKey(key));
        if (deletable.length > 0) {
          await client.del(...deletable);
        }
      }
    }
  } catch (error) {
    if (redisConnected) {
      // Redis 可达但清理失败：缓存会继续返回旧菜单/权限，必须让 seed 失败，
      // 避免运维误以为数据已收敛。Redis 完全不可用时仍降级为告警。
      throw new Error(
        `seed 清理 Redis 缓存失败: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    console.warn(
      "清理缓存失败（Redis 不可用时不影响 seed）：",
      error instanceof Error ? error.message : error,
    );
  } finally {
    client.disconnect();
  }
}

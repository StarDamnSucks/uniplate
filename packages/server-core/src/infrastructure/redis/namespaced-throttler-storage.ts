/**
 * @file 限流 Redis 存储命名空间包装
 *
 * `@nest-lab/throttler-storage-redis` 生成的 key 形如
 * `{<tracker>:<throttlerName>}:hits` / `:blocked`，默认 tracker 是客户端 IP，
 * 完全没有项目命名空间。多项目共用 Redis 时，运维用 SCAN/KEYS 排查或清理
 * 无法区分限流 key 与业务 key，因此统一加上 `throttle:` 前缀。
 */
import type { ThrottlerStorage } from "@nestjs/throttler";
import { REDIS_KEYS } from "@uniplate/contracts";

/** 带项目命名空间的限流存储（装饰器模式，不改动上游的窗口与阻塞逻辑） */
export class NamespacedThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly inner: ThrottlerStorage) {}

  /**
   * 记录一次请求并返回限流状态
   *
   * 只在 key 前加命名空间；窗口、上限、阻塞与 Lua 脚本全部沿用上游实现，
   * 避免自己维护脚本与 Redis Cluster 的 hash tag 规则。
   */
  increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): ReturnType<ThrottlerStorage["increment"]> {
    return this.inner.increment(
      `${REDIS_KEYS.THROTTLE}${key}`,
      ttl,
      limit,
      blockDuration,
      throttlerName,
    );
  }
}

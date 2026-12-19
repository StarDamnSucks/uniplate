/**
 * @file 日志保留指标
 *
 * 归档过程中的指标写入集中在这里：指标失败只吞掉，不能影响归档本身。
 */

import { RedisService } from "@uniplate/server-core";
import { REDIS_KEYS } from "@uniplate/contracts";

/** 归档冲突计数（主键相同但内容不同而跳过的行） */
export const LOG_ARCHIVE_CONFLICT_METRIC =
  REDIS_KEYS.METRICS_LOG_ARCHIVE_CONFLICT;

/**
 * 冲突计数的滚动 TTL（7 天）
 *
 * 计数只在最近一个归档周期内有排查价值；不设 TTL 会变成只增不减的死 key。
 * TTL 在首次 INCR 时设置，之后不随每次递增刷新。
 */
export const LOG_ARCHIVE_CONFLICT_METRIC_TTL_SECONDS = 7 * 24 * 60 * 60;

export class LogRetentionMetrics {
  constructor(private readonly redis: RedisService) {}

  /** 记录一次归档冲突（带滚动 TTL）；Redis 故障时静默忽略 */
  async recordArchiveConflict(): Promise<void> {
    try {
      await this.redis.incr(
        LOG_ARCHIVE_CONFLICT_METRIC,
        LOG_ARCHIVE_CONFLICT_METRIC_TTL_SECONDS,
      );
    } catch {
      // 指标写入失败不影响归档
    }
  }
}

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

export class LogRetentionMetrics {
  constructor(private readonly redis: RedisService) {}

  /** 记录一次归档冲突；Redis 故障时静默忽略 */
  async recordArchiveConflict(): Promise<void> {
    try {
      await this.redis.getClient().incr(LOG_ARCHIVE_CONFLICT_METRIC);
    } catch {
      // 指标写入失败不影响归档
    }
  }
}

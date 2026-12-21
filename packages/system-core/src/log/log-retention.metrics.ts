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

/**
 * 日志保留 Cron 的进程内运行统计（进程重启后清零）
 *
 * 指标在 admin-api 导出，服务在 system-core，因此用模块级对象共享
 * （与 LOGIN_LOG_STATS 同一模式）。
 */
export interface LogArchiveStats {
  /** 最近一次完整成功的 Unix 时间戳（秒）；0 表示尚未成功 */
  lastSuccessTimestampSeconds: number;
  /** 最近一次已结束运行（成功或失败）的耗时（秒） */
  lastDurationSeconds: number;
  /** 当前是否正在执行（用于判断任务是否卡死） */
  running: boolean;
  /** 当前运行开始时间（毫秒时间戳）；未运行时为 0 */
  runningStartedAtMs: number;
  /** 定时归档累计移出在线表的操作日志条数 */
  archivedOperationRows: number;
  /** 定时归档累计移出在线表的登录日志条数 */
  archivedLoginRows: number;
  /** 定时清理累计删除的操作日志归档条数 */
  purgedOperationRows: number;
  /** 定时清理累计删除的登录日志归档条数 */
  purgedLoginRows: number;
  /** 定时保留任务最终失败的运行次数（在线归档或归档表清理失败） */
  failedRuns: number;
  /** 启动时检测到错过窗口并触发补跑的次数 */
  catchUpRuns: number;
}

/** 全局共享的日志保留统计 */
export const LOG_ARCHIVE_STATS: LogArchiveStats = {
  lastSuccessTimestampSeconds: 0,
  lastDurationSeconds: 0,
  running: false,
  runningStartedAtMs: 0,
  archivedOperationRows: 0,
  archivedLoginRows: 0,
  purgedOperationRows: 0,
  purgedLoginRows: 0,
  failedRuns: 0,
  catchUpRuns: 0,
};

export class LogRetentionMetrics {
  constructor(private readonly redis: RedisService) {}

  /** 标记一次定时保留任务开始 */
  beginRun(startedAtMs: number = Date.now()): void {
    LOG_ARCHIVE_STATS.running = true;
    LOG_ARCHIVE_STATS.runningStartedAtMs = startedAtMs;
  }

  /**
   * 记录一次定时保留任务结束
   *
   * @param startedAtMs - 开始时间（毫秒时间戳）
   * @param success - 在线归档与已启用的归档表清理是否全部成功
   * @param finishedAtMs - 结束时间（毫秒时间戳，默认当前时间）
   */
  finishRun(
    startedAtMs: number,
    success: boolean,
    finishedAtMs: number = Date.now(),
  ): void {
    LOG_ARCHIVE_STATS.running = false;
    LOG_ARCHIVE_STATS.runningStartedAtMs = 0;
    LOG_ARCHIVE_STATS.lastDurationSeconds = Math.max(
      0,
      (finishedAtMs - startedAtMs) / 1000,
    );
    if (success) {
      LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds = Math.floor(
        finishedAtMs / 1000,
      );
    }
  }

  /** 累计一次定时归档移出在线表的行数 */
  recordArchived(operationLogs: number, loginLogs: number): void {
    if (Number.isFinite(operationLogs) && operationLogs > 0) {
      LOG_ARCHIVE_STATS.archivedOperationRows += operationLogs;
    }
    if (Number.isFinite(loginLogs) && loginLogs > 0) {
      LOG_ARCHIVE_STATS.archivedLoginRows += loginLogs;
    }
  }

  /** 累计一次定时清理归档表的行数 */
  recordPurged(operationLogs: number, loginLogs: number): void {
    if (Number.isFinite(operationLogs) && operationLogs > 0) {
      LOG_ARCHIVE_STATS.purgedOperationRows += operationLogs;
    }
    if (Number.isFinite(loginLogs) && loginLogs > 0) {
      LOG_ARCHIVE_STATS.purgedLoginRows += loginLogs;
    }
  }

  /** 累计一次最终失败的定时保留运行（重试耗尽或部分任务失败） */
  recordFailure(): void {
    LOG_ARCHIVE_STATS.failedRuns += 1;
  }

  /** 累计一次启动补跑 */
  recordCatchUp(): void {
    LOG_ARCHIVE_STATS.catchUpRuns += 1;
  }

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

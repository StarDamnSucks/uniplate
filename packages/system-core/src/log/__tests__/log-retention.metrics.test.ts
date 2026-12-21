import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LOG_ARCHIVE_STATS,
  LogRetentionMetrics,
} from "../log-retention.metrics";

/** 重置共享统计，避免用例间相互污染 */
function resetArchiveStats(): void {
  Object.assign(LOG_ARCHIVE_STATS, {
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
  });
}

describe("LogRetentionMetrics", () => {
  beforeEach(resetArchiveStats);
  afterEach(resetArchiveStats);

  it("beginRun/finishRun 应维护运行状态、最近成功时间与耗时", () => {
    const metrics = new LogRetentionMetrics({} as never);

    metrics.beginRun(1_000);
    expect(LOG_ARCHIVE_STATS.running).toBe(true);
    expect(LOG_ARCHIVE_STATS.runningStartedAtMs).toBe(1_000);

    metrics.finishRun(1_000, true, 3_500);
    expect(LOG_ARCHIVE_STATS.running).toBe(false);
    expect(LOG_ARCHIVE_STATS.runningStartedAtMs).toBe(0);
    expect(LOG_ARCHIVE_STATS.lastDurationSeconds).toBe(2.5);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBe(3);
  });

  it("失败运行只更新耗时，不推进最近成功时间", () => {
    const metrics = new LogRetentionMetrics({} as never);
    metrics.finishRun(10_000, true, 12_000);

    metrics.beginRun(20_000);
    metrics.finishRun(20_000, false, 23_000);

    expect(LOG_ARCHIVE_STATS.running).toBe(false);
    expect(LOG_ARCHIVE_STATS.lastDurationSeconds).toBe(3);
    expect(LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds).toBe(12);
  });

  it("recordArchived/recordPurged 只累计正数行数", () => {
    const metrics = new LogRetentionMetrics({} as never);

    metrics.recordArchived(12, 3);
    metrics.recordArchived(-1, Number.NaN);
    metrics.recordPurged(7, 2);
    metrics.recordPurged(0, -2);

    expect(LOG_ARCHIVE_STATS.archivedOperationRows).toBe(12);
    expect(LOG_ARCHIVE_STATS.archivedLoginRows).toBe(3);
    expect(LOG_ARCHIVE_STATS.purgedOperationRows).toBe(7);
    expect(LOG_ARCHIVE_STATS.purgedLoginRows).toBe(2);
  });

  it("recordFailure/recordCatchUp 应累计失败与启动补跑次数", () => {
    const metrics = new LogRetentionMetrics({} as never);

    metrics.recordFailure();
    metrics.recordFailure();
    metrics.recordCatchUp();

    expect(LOG_ARCHIVE_STATS.failedRuns).toBe(2);
    expect(LOG_ARCHIVE_STATS.catchUpRuns).toBe(1);
  });

  it("归档冲突计数写入 Redis 带 7 天 TTL，失败时静默忽略", async () => {
    const incr = vi.fn().mockResolvedValue(1);
    const metrics = new LogRetentionMetrics({ incr } as never);

    await metrics.recordArchiveConflict();
    expect(incr).toHaveBeenCalledWith(
      "metrics:log:archive:conflict",
      7 * 24 * 60 * 60,
    );

    incr.mockRejectedValueOnce(new Error("redis down"));
    await expect(metrics.recordArchiveConflict()).resolves.toBeUndefined();
  });
});

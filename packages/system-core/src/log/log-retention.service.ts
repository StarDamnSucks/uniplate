/**
 * @file 日志保留策略服务
 *
 * 每天凌晨把超过保留期的操作日志/登录日志分批搬入归档表。
 * 通过 LOG_RETENTION_DAYS 控制在线表保留天数（默认 180）；
 * 显式设置为 0 时不执行。
 *
 * 本类只做编排：定时调度见 log-retention.scheduler，互斥锁见
 * log-archive-lock.service，原生 SQL 见 log-archive.repository，
 * 指标见 log-retention.metrics。
 */

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { getLogEnv, PrismaService, RedisService } from "@uniplate/server-core";

import { LogArchiveLockService } from "./log-archive-lock.service";
import { LogArchiveRepository } from "./log-archive.repository";
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_LOG_ARCHIVE_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_MAX_BATCHES,
} from "./log-retention.constants";
import { LogRetentionMetrics } from "./log-retention.metrics";
import { LogRetentionScheduler } from "./log-retention.scheduler";
import type {
  DomainArchiveResult,
  DomainPurgeResult,
  LogArchiveBatchProgress,
  LogArchivePurgeResult,
  LogArchiveScope,
  LogCleanupResult,
  LogCleanupProgress,
  LogDomain,
} from "./log-retention.types";

export {
  DEFAULT_LOG_ARCHIVE_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_TIMEZONE,
} from "./log-retention.constants";
export type {
  LogArchivePurgeResult,
  LogArchiveScope,
  LogCleanupResult,
  LogCleanupProgress,
  LogDomain,
} from "./log-retention.types";

@Injectable()
export class LogRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LogRetentionService.name);

  /** 归档/清理 SQL */
  private readonly repository: LogArchiveRepository;

  /** 归档互斥锁 */
  private readonly lock: LogArchiveLockService;

  /** 归档指标 */
  private readonly metrics: LogRetentionMetrics;

  /** 定时任务注册与关闭状态 */
  private readonly scheduler: LogRetentionScheduler;

  /** 单次调度的最大尝试次数（含首次） */
  private static readonly RETRY_MAX_ATTEMPTS = 3;

  /** 重试退避基数：第 N 次重试等待 N × 5 秒 */
  private static readonly RETRY_BASE_DELAY_MS = 5_000;

  /** 重试等待（测试可替换，避免真实等待） */
  private sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });

  constructor(
    prisma: PrismaService,
    redis: RedisService,
    @Optional() schedulerRegistry?: SchedulerRegistry,
  ) {
    this.repository = new LogArchiveRepository(prisma);
    this.lock = new LogArchiveLockService(redis);
    this.metrics = new LogRetentionMetrics(redis);
    this.scheduler = new LogRetentionScheduler(
      () => this.handleCron(),
      schedulerRegistry,
    );
  }

  /** 注册每日归档定时任务（见调度器） */
  onModuleInit(): void {
    this.scheduler.onModuleInit();
  }

  /** 应用关闭时停止定时任务并禁止重试（见调度器） */
  onModuleDestroy(): void {
    this.scheduler.onModuleDestroy();
  }

  /** 定时任务入口：在线归档与归档表清理各自独立重试 */
  async handleCron(): Promise<void> {
    const env = getLogEnv();
    const days = env.LOG_RETENTION_DAYS ?? DEFAULT_LOG_RETENTION_DAYS;
    // 0 表示关闭整套自动保留任务（在线归档与归档表清理）
    if (days <= 0) return;

    await this.runWithRetry("定时归档过期日志失败", () => this.cleanup(days));

    // 归档表清理独立执行：在线归档失败不应阻止已过期的归档数据被清除
    const archiveDays =
      env.LOG_ARCHIVE_RETENTION_DAYS ?? DEFAULT_LOG_ARCHIVE_RETENTION_DAYS;
    if (archiveDays <= 0) return;

    await this.runWithRetry("定时清理归档日志失败", () =>
      this.purgeArchives(archiveDays),
    );
  }

  /**
   * 带有限重试地执行保留任务
   *
   * 每日任务只跑一次，Redis/数据库瞬时故障不应让当天清理直接作废；
   * 重试在当前 tick 内完成，达到上限后记录错误并等待下一次调度。
   *
   * @param failureMessage - 失败日志文案
   * @param task - 要执行的任务
   */
  private async runWithRetry(
    failureMessage: string,
    task: () => Promise<unknown>,
  ): Promise<void> {
    for (
      let attempt = 1;
      attempt <= LogRetentionService.RETRY_MAX_ATTEMPTS;
      attempt++
    ) {
      if (this.scheduler.isStopped) return;
      try {
        await task();
        return;
      } catch (error) {
        this.logger.error(
          failureMessage,
          error instanceof Error ? error.stack : String(error),
        );
        if (attempt === LogRetentionService.RETRY_MAX_ATTEMPTS) return;
        await this.sleep(LogRetentionService.RETRY_BASE_DELAY_MS * attempt);
      }
    }
  }

  /**
   * 按保留天数归档在线日志
   *
   * @param retentionDays - 在线表保留天数（必须大于 0）
   */
  async cleanup(retentionDays: number): Promise<LogCleanupResult> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
      throw new Error("retentionDays 必须为大于 0 的数字");
    }

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return this.archiveBefore(cutoff);
  }

  /**
   * 把早于 cutoff 的在线日志搬入归档表
   *
   * 供定时任务与「批量清理」接口共用：手动清理也必须先归档，
   * 不能绕过 LOG_RETENTION_DAYS 的保留策略直接物理删除。
   *
   * @param cutoff - 归档截止时间（早于该时间的日志被搬移）
   * @param options.domains - 只处理指定域；默认两类都处理（定时任务）
   * @param options.throwOnBusy - 锁被占用时抛 409，而不是静默跳过
   * @param options.scope - 数据范围；缺省表示不限制（定时任务/管理员）
   * @param options.onProgress - 每批归档完成后的进度回调（供后台任务轮询）
   */
  async archiveBefore(
    cutoff: Date,
    options?: {
      throwOnBusy?: boolean;
      domains?: LogDomain[];
      scope?: LogArchiveScope;
      onProgress?: (progress: LogCleanupProgress) => void;
    },
  ): Promise<LogCleanupResult> {
    const domains = new Set<LogDomain>(
      options?.domains ?? ["operation", "login"],
    );

    const env = getLogEnv();
    const batchSize = env.LOG_ARCHIVE_BATCH_SIZE ?? DEFAULT_BATCH_SIZE;
    const maxBatches = env.LOG_ARCHIVE_MAX_BATCHES ?? DEFAULT_MAX_BATCHES;

    // 多副本/定时任务与手动清理可能并发：用 Redis 锁互斥，避免重复扫描
    // 与归档表写入放大。Redis 故障时降级为不加锁（与缓存降级策略一致）。
    const guard = await this.lock.acquire({
      batchSize,
      maxBatches,
      throwOnBusy: Boolean(options?.throwOnBusy),
    });
    if (!guard) {
      return {
        operationLogs: 0,
        loginLogs: 0,
        truncated: false,
        conflicted: false,
      };
    }

    try {
      let operations: DomainArchiveResult = {
        deleted: 0,
        inserted: 0,
        truncated: false,
        conflicted: false,
      };
      let logins: DomainArchiveResult = {
        deleted: 0,
        inserted: 0,
        truncated: false,
        conflicted: false,
      };
      let firstError: unknown;

      if (domains.has("operation")) {
        try {
          operations = await this.repository.archiveOperationLogs(
            cutoff,
            batchSize,
            maxBatches,
            options?.scope?.operation,
            this.wrapProgress("operation", options?.onProgress),
          );
        } catch (error) {
          firstError = error;
          this.logger.error(
            "归档操作日志失败，继续尝试登录日志",
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (domains.has("login")) {
        try {
          logins = await this.repository.archiveLoginLogs(
            cutoff,
            batchSize,
            maxBatches,
            options?.scope?.loginUsernames,
            this.wrapProgress("login", options?.onProgress),
          );
        } catch (error) {
          firstError ??= error;
          this.logger.error(
            "归档登录日志失败",
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (firstError) {
        throw firstError;
      }

      await this.reportConflict("操作日志", operations.conflicted);
      await this.reportConflict("登录日志", logins.conflicted);

      this.logger.log(
        `已归档 ${operations.deleted} 条操作日志（写入 ${operations.inserted}）、` +
          `${logins.deleted} 条登录日志（写入 ${logins.inserted}）` +
          `（早于 ${cutoff.toISOString()}）`,
      );

      return {
        operationLogs: operations.deleted,
        loginLogs: logins.deleted,
        truncated: operations.truncated || logins.truncated,
        conflicted: operations.conflicted || logins.conflicted,
      };
    } finally {
      await guard.release();
    }
  }

  /** 把仓储的单批进度补上日志域后转发给调用方；回调异常不影响归档 */
  private wrapProgress(
    domain: LogDomain,
    onProgress?: (progress: LogCleanupProgress) => void,
  ): ((progress: LogArchiveBatchProgress) => void) | undefined {
    if (!onProgress) return undefined;
    return (progress) => {
      try {
        onProgress({ domain, ...progress });
      } catch {
        // 进度回调仅用于可观测性，失败不应中断归档
      }
    };
  }

  /**
   * 清理超过保留期的归档日志
   *
   * 归档表同样含个人数据（username、IP、UA），必须有保留上限；
   * 按 archived_at（实际搬入时间）计算，超期直接物理删除。
   *
   * @param retentionDays - 归档表保留天数（必须大于 0）
   */
  async purgeArchives(retentionDays: number): Promise<LogArchivePurgeResult> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
      throw new Error("retentionDays 必须为大于 0 的数字");
    }

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return this.purgeArchiveBefore(cutoff);
  }

  /**
   * 删除 archived_at 早于 cutoff 的归档日志
   *
   * 与归档任务共用同一把锁；分批删除并用 SKIP LOCKED，
   * 避免长事务与并发实例互相阻塞。
   *
   * @param cutoff - 归档截止时间（archived_at 早于该时间的行被删除）
   * @param options.throwOnBusy - 锁被占用时抛 409，而不是静默跳过
   */
  async purgeArchiveBefore(
    cutoff: Date,
    options?: { throwOnBusy?: boolean },
  ): Promise<LogArchivePurgeResult> {
    const env = getLogEnv();
    const batchSize = env.LOG_ARCHIVE_BATCH_SIZE ?? DEFAULT_BATCH_SIZE;
    const maxBatches = env.LOG_ARCHIVE_MAX_BATCHES ?? DEFAULT_MAX_BATCHES;

    const guard = await this.lock.acquire({
      batchSize,
      maxBatches,
      throwOnBusy: Boolean(options?.throwOnBusy),
    });
    if (!guard) {
      return { operationLogs: 0, loginLogs: 0, truncated: false };
    }

    try {
      let operation: DomainPurgeResult = { deleted: 0, truncated: false };
      let login: DomainPurgeResult = { deleted: 0, truncated: false };
      let firstError: unknown;

      try {
        operation = await this.repository.purgeArchiveDomain(
          "operation",
          cutoff,
          batchSize,
          maxBatches,
        );
      } catch (error) {
        firstError = error;
        this.logger.error(
          "清理操作日志归档表失败，继续尝试登录日志归档表",
          error instanceof Error ? error.stack : String(error),
        );
      }

      try {
        login = await this.repository.purgeArchiveDomain(
          "login",
          cutoff,
          batchSize,
          maxBatches,
        );
      } catch (error) {
        firstError ??= error;
        this.logger.error(
          "清理登录日志归档表失败",
          error instanceof Error ? error.stack : String(error),
        );
      }

      if (firstError) {
        throw firstError;
      }

      this.logger.log(
        `已清理 ${operation.deleted} 条操作日志归档、` +
          `${login.deleted} 条登录日志归档` +
          `（archived_at 早于 ${cutoff.toISOString()}）`,
      );

      return {
        operationLogs: operation.deleted,
        loginLogs: login.deleted,
        truncated: operation.truncated || login.truncated,
      };
    } finally {
      await guard.release();
    }
  }

  /**
   * 单条删除前把该行搬入归档表（见仓储）
   *
   * @param domain - 日志域
   * @param id - 主键
   */
  async archiveSingleLog(
    domain: LogDomain,
    id: bigint,
  ): Promise<"deleted" | "conflict" | "missing"> {
    return this.repository.archiveSingleLog(domain, id);
  }

  /** 记录冲突指标并告警；指标失败不影响归档结果 */
  private async reportConflict(
    label: string,
    conflicted: boolean,
  ): Promise<void> {
    if (!conflicted) return;
    await this.metrics.recordArchiveConflict();
    this.logger.warn(
      `${label}存在主键与归档相同但内容不同的记录，已跳过且未删除；` +
        "请检查序列回拨或恢复重放",
    );
  }
}

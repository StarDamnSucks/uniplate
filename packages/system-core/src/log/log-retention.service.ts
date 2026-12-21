/**
 * @file 日志保留策略服务
 *
 * 每天凌晨把超过保留期的操作日志/登录日志分批搬入归档表。
 * 通过 LOG_RETENTION_DAYS 控制在线表保留天数（默认 180）；
 * 显式设置为 0 时不执行。
 *
 * 本类只做编排：定时调度见 log-retention.scheduler，原生 SQL 见
 * log-archive.repository，指标见 log-retention.metrics。多副本并发由
 * 仓储每批 SQL 的 `FOR UPDATE SKIP LOCKED` + `ON CONFLICT` 行锁控制，
 * 不持有全局长锁；调度状态与按窗口抢占见 log-retention-state，窗口计算见
 * log-retention-window。
 */

import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import {
  getLogEnv,
  PrismaService,
  recordActiveSpanError,
  RedisService,
  runInJobSpan,
} from "@uniplate/server-core";

import { LogArchiveRepository } from "./log-archive.repository";
import {
  DEFAULT_BATCH_SIZE,
  DEFAULT_LOG_ARCHIVE_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_DAYS,
  DEFAULT_LOG_RETENTION_SHUTDOWN_WAIT_MS,
  DEFAULT_LOG_RETENTION_TIMEZONE,
  DEFAULT_MAX_BATCHES,
} from "./log-retention.constants";
import {
  LOG_ARCHIVE_STATS,
  LogRetentionMetrics,
} from "./log-retention.metrics";
import { LogRetentionScheduler } from "./log-retention.scheduler";
import {
  LogRetentionStateStore,
  type LogRetentionState,
} from "./log-retention-state";
import { latestDueRetentionWindow } from "./log-retention-window";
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

/** 把捕获到的未知异常归一为 Error，保留原始错误消息 */
function toError(error: unknown): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string") return new Error(error);
  if (
    typeof error === "number" ||
    typeof error === "bigint" ||
    typeof error === "boolean"
  ) {
    return new Error(String(error));
  }
  return new Error("日志归档失败：未知异常");
}

@Injectable()
export class LogRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LogRetentionService.name);

  /** 归档/清理 SQL */
  private readonly repository: LogArchiveRepository;

  /** 归档指标 */
  private readonly metrics: LogRetentionMetrics;

  /** 定时任务注册与关闭状态 */
  private readonly scheduler: LogRetentionScheduler;

  /** 持久化调度状态与窗口抢占（Redis） */
  private readonly stateStore: LogRetentionStateStore;

  /** 当前进程内在途的保留任务（用于同进程去重与关闭等待） */
  private inFlight: Promise<void> | null = null;

  /** 最近一次读取/写入的持久化状态 */
  private state: LogRetentionState | null = null;

  /** 关闭时等待在途批次的上限（毫秒，测试可调整） */
  private shutdownWaitMs = DEFAULT_LOG_RETENTION_SHUTDOWN_WAIT_MS;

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
    this.metrics = new LogRetentionMetrics(redis);
    this.stateStore = new LogRetentionStateStore(redis);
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

  /**
   * 启动时检测错过的调度窗口并补跑
   *
   * 由应用入口在开始监听后调用（不阻塞启动）。最近到期窗口已成功则跳过；
   * 多个实例同时启动时由窗口抢占保证只有一个执行。
   */
  async catchUpMissedWindow(): Promise<void> {
    if (this.scheduler.isStopped) return;
    const env = getLogEnv();
    const days = env.LOG_RETENTION_DAYS ?? DEFAULT_LOG_RETENTION_DAYS;
    if (days <= 0) return;
    const timeZone =
      env.LOG_RETENTION_TIMEZONE ?? DEFAULT_LOG_RETENTION_TIMEZONE;
    const windowKey = latestDueRetentionWindow(new Date(), timeZone);
    await this.runForWindow(windowKey, "catch-up");
  }

  /**
   * 等待在途保留任务结束（上限 shutdownWaitMs）
   *
   * 入口层在释放 Prisma/Redis 之前调用：先停止后续调度，再等待当前批次
   * 完成（仓储会在批次间看到停止标记后提前结束）。超时只告警不抛错，
   * 让优雅关闭继续；后续重试由下一次启动或次日窗口补齐。
   */
  async drain(): Promise<void> {
    this.scheduler.onModuleDestroy();
    const inFlight = this.inFlight;
    if (!inFlight) return;

    let timer: NodeJS.Timeout | undefined;
    try {
      const outcome = await Promise.race([
        inFlight.then(
          () => "done" as const,
          () => "failed" as const,
        ),
        new Promise<"timeout">((resolve) => {
          timer = setTimeout(() => resolve("timeout"), this.shutdownWaitMs);
          timer.unref?.();
        }),
      ]);
      if (outcome === "timeout") {
        this.logger.warn(
          `等待日志归档批次结束超时（${this.shutdownWaitMs}ms），继续关闭流程`,
        );
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 定时任务入口：在线归档与归档表清理各自独立重试 */
  async handleCron(): Promise<void> {
    if (this.scheduler.isStopped) return;
    const env = getLogEnv();
    const timeZone =
      env.LOG_RETENTION_TIMEZONE ?? DEFAULT_LOG_RETENTION_TIMEZONE;
    const windowKey = latestDueRetentionWindow(new Date(), timeZone);
    await this.runForWindow(windowKey, "scheduled");
  }

  /**
   * 在 job span 内按窗口执行保留任务（同进程内并发调用去重）
   *
   * @param windowKey - 调度窗口 YYYY-MM-DD
   * @param trigger - 触发来源：定时器或启动补跑
   */
  private runForWindow(
    windowKey: string,
    trigger: "scheduled" | "catch-up",
  ): Promise<void> {
    if (this.scheduler.isStopped) return Promise.resolve();
    if (this.inFlight) return this.inFlight;

    // 一次触发包成一个 job span，日志按 trace_id/span_id/job_run_id 串联
    const run = runInJobSpan(
      {
        name: "log-retention",
        type: "scheduled",
        attributes: {
          "log.retention.trigger": trigger,
          "log.retention.window": windowKey,
        },
      },
      async () => {
        await this.executeWindow(windowKey, trigger);
      },
    );
    const tracked = run.finally(() => {
      this.inFlight = null;
    });
    this.inFlight = tracked;
    return tracked;
  }

  /**
   * 按窗口执行一次保留任务
   *
   * 顺序：读取持久化状态 → 已完成则跳过 → 抢占窗口 → 归档/清理（可协作停止）
   * → 成功持久化窗口并保留抢占直至 TTL；失败/关闭中止时释放抢占以便重试。
   *
   * @param windowKey - 调度窗口 YYYY-MM-DD
   * @param trigger - 触发来源
   */
  private async executeWindow(
    windowKey: string,
    trigger: "scheduled" | "catch-up",
  ): Promise<void> {
    const env = getLogEnv();
    const days = env.LOG_RETENTION_DAYS ?? DEFAULT_LOG_RETENTION_DAYS;
    // 0 表示关闭整套自动保留任务（在线归档与归档表清理）
    if (days <= 0) return;

    const state = await this.stateStore.load();
    if (state) this.applyState(state);
    if (state?.lastSuccessWindow && state.lastSuccessWindow >= windowKey) {
      this.logger.log(`日志保留窗口 ${windowKey} 已完成，跳过重复执行`);
      return;
    }

    const claim = await this.stateStore.claimWindow(windowKey);
    if (!claim.claimed) {
      this.logger.log(`日志保留窗口 ${windowKey} 正由其他实例处理，跳过`);
      return;
    }
    if (trigger === "catch-up") {
      this.metrics.recordCatchUp();
    }

    const startedAtMs = Date.now();
    this.metrics.beginRun(startedAtMs);
    let succeeded = false;
    let aborted = false;
    let failureMessage: string | undefined;
    try {
      const archive = await this.runWithRetry(
        "定时归档过期日志失败",
        () =>
          this.cleanup(days, () => this.scheduler.isStopped),
      );
      if (archive.value) {
        this.metrics.recordArchived(
          archive.value.operationLogs,
          archive.value.loginLogs,
        );
      }
      if (archive.error !== undefined) {
        failureMessage = toError(archive.error).message;
      }
      aborted = this.scheduler.isStopped;

      // 归档表清理独立执行：在线归档失败不应阻止已过期的归档数据被清除
      let purgeOk = true;
      const archiveDays =
        env.LOG_ARCHIVE_RETENTION_DAYS ??
        DEFAULT_LOG_ARCHIVE_RETENTION_DAYS;
      if (!aborted && archiveDays > 0) {
        const purge = await this.runWithRetry(
          "定时清理归档日志失败",
          () =>
            this.purgeArchives(archiveDays, () => this.scheduler.isStopped),
        );
        if (purge.value) {
          this.metrics.recordPurged(
            purge.value.operationLogs,
            purge.value.loginLogs,
          );
        }
        if (purge.error !== undefined) {
          failureMessage ??= toError(purge.error).message;
        }
        purgeOk = purge.ok;
        aborted = aborted || this.scheduler.isStopped;
      }
      succeeded = archive.ok && purgeOk && !aborted;
    } catch (error) {
      // 状态/指标等非重试路径的意外异常同样兜底，避免定时任务崩溃
      this.logger.error(
        "定时归档任务异常",
        error instanceof Error ? error.stack : String(error),
      );
      failureMessage ??= toError(error).message;
    } finally {
      const finishedAtMs = Date.now();
      this.metrics.finishRun(startedAtMs, succeeded, finishedAtMs);
      if (succeeded) {
        this.state = {
          ...(this.state ?? {}),
          version: 1,
          lastSuccessWindow: windowKey,
          lastSuccessAtMs: finishedAtMs,
        };
        await this.stateStore.save(this.state);
      } else {
        const failed = failureMessage !== undefined || !aborted;
        if (failed) {
          this.metrics.recordFailure();
          this.state = {
            ...(this.state ?? {}),
            version: 1,
            lastFailureWindow: windowKey,
            lastFailureAtMs: finishedAtMs,
            lastFailureMessage: (failureMessage ?? "未知错误").slice(0, 500),
          };
          await this.stateStore.save(this.state);
        }
        // 失败或关闭中止都释放本窗口抢占，允许其他实例/下次启动重试
        await this.stateStore.releaseClaim(windowKey, claim.token);
      }
    }
  }

  /** 把持久化状态同步到进程内统计（最近成功时间跨重启保留） */
  private applyState(state: LogRetentionState): void {
    this.state = state;
    if (state.lastSuccessAtMs !== undefined) {
      const persistedSeconds = Math.floor(state.lastSuccessAtMs / 1000);
      if (persistedSeconds > LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds) {
        LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds = persistedSeconds;
      }
    }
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
  private async runWithRetry<T>(
    failureMessage: string,
    task: () => Promise<T>,
  ): Promise<{ ok: boolean; value?: T; error?: unknown }> {
    let lastError: unknown;
    for (
      let attempt = 1;
      attempt <= LogRetentionService.RETRY_MAX_ATTEMPTS;
      attempt++
    ) {
      if (this.scheduler.isStopped) return { ok: false, error: lastError };
      try {
        const value = await task();
        return { ok: true, value };
      } catch (error) {
        lastError = error;
        this.logger.error(
          failureMessage,
          error instanceof Error ? error.stack : String(error),
        );
        if (attempt === LogRetentionService.RETRY_MAX_ATTEMPTS) {
          // 异常已由重试循环兜底，但 span 仍应体现任务最终失败
          recordActiveSpanError(error);
          return { ok: false, error };
        }
        await this.sleep(LogRetentionService.RETRY_BASE_DELAY_MS * attempt);
      }
    }
    return { ok: false, error: lastError };
  }

  /**
   * 按保留天数归档在线日志
   *
   * @param retentionDays - 在线表保留天数（必须大于 0）
   */
  async cleanup(
    retentionDays: number,
    shouldStop?: () => boolean,
  ): Promise<LogCleanupResult> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
      throw new Error("retentionDays 必须为大于 0 的数字");
    }

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return this.archiveBefore(cutoff, { shouldStop });
  }

  /**
   * 把早于 cutoff 的在线日志搬入归档表
   *
   * 供定时任务与「批量清理」接口共用：手动清理也必须先归档，
   * 不能绕过 LOG_RETENTION_DAYS 的保留策略直接物理删除。
   *
   * @param cutoff - 归档截止时间（早于该时间的日志被搬移）
   * @param options.domains - 只处理指定域；默认两类都处理（定时任务）
   * @param options.scope - 数据范围；缺省表示不限制（定时任务/管理员）
   * @param options.onProgress - 每批归档完成后的进度回调（供后台任务轮询）
   */
  async archiveBefore(
    cutoff: Date,
    options?: {
      domains?: LogDomain[];
      scope?: LogArchiveScope | undefined;
      onProgress?: (progress: LogCleanupProgress) => void;
      /** 协作停止检查：完成当前批次后不再开启下一批（关闭时使用） */
      shouldStop?: (() => boolean) | undefined;
    },
  ): Promise<LogCleanupResult> {
    const domains = new Set<LogDomain>(
      options?.domains ?? ["operation", "login"],
    );

    const env = getLogEnv();
    const batchSize = env.LOG_ARCHIVE_BATCH_SIZE ?? DEFAULT_BATCH_SIZE;
    const maxBatches = env.LOG_ARCHIVE_MAX_BATCHES ?? DEFAULT_MAX_BATCHES;

    // 多副本/定时任务与手动清理可能并发：不持有整轮任务的长锁。
    // 仓储每批 SQL 用 `FOR UPDATE SKIP LOCKED` 选行、`ON CONFLICT` 写入并
    // 只删除本批已归档的行，同一行只会被一个事务处理，其他事务跳过并继续
    // 下一批；极端情况下本批不足量，由 `hasPending*` 复探后下次运行续跑。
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
          options?.shouldStop,
        );
      } catch (error) {
        firstError = error;
        this.logger.error(
          "归档操作日志失败，继续尝试登录日志",
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    if (domains.has("login") && !options?.shouldStop?.()) {
      try {
        logins = await this.repository.archiveLoginLogs(
          cutoff,
          batchSize,
          maxBatches,
          options?.scope?.loginUsernames,
          this.wrapProgress("login", options?.onProgress),
          options?.shouldStop,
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
      throw toError(firstError);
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
  async purgeArchives(
    retentionDays: number,
    shouldStop?: () => boolean,
  ): Promise<LogArchivePurgeResult> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
      throw new Error("retentionDays 必须为大于 0 的数字");
    }

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return this.purgeArchiveBefore(cutoff, shouldStop);
  }

  /**
   * 删除 archived_at 早于 cutoff 的归档日志
   *
   * 分批删除并用 SKIP LOCKED：每批只是短语句，多个实例并发时各自处理
   * 未被锁住的行，不持有整轮任务的长事务。
   *
   * @param cutoff - 归档截止时间（archived_at 早于该时间的行被删除）
   */
  async purgeArchiveBefore(
    cutoff: Date,
    shouldStop?: () => boolean,
  ): Promise<LogArchivePurgeResult> {
    const env = getLogEnv();
    const batchSize = env.LOG_ARCHIVE_BATCH_SIZE ?? DEFAULT_BATCH_SIZE;
    const maxBatches = env.LOG_ARCHIVE_MAX_BATCHES ?? DEFAULT_MAX_BATCHES;

    let operation: DomainPurgeResult = { deleted: 0, truncated: false };
    let login: DomainPurgeResult = { deleted: 0, truncated: false };
    let firstError: unknown;

    try {
      operation = await this.repository.purgeArchiveDomain(
        "operation",
        cutoff,
        batchSize,
        maxBatches,
        shouldStop,
      );
    } catch (error) {
      firstError = error;
      this.logger.error(
        "清理操作日志归档表失败，继续尝试登录日志归档表",
        error instanceof Error ? error.stack : String(error),
      );
    }

    try {
      if (!shouldStop?.()) {
        login = await this.repository.purgeArchiveDomain(
          "login",
          cutoff,
          batchSize,
          maxBatches,
          shouldStop,
        );
      }
    } catch (error) {
      firstError ??= error;
      this.logger.error(
        "清理登录日志归档表失败",
        error instanceof Error ? error.stack : String(error),
      );
    }

    if (firstError) {
      throw toError(firstError);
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

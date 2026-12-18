/**
 * @file 操作日志可靠投递
 *
 * 操作日志在响应之后异步写入。旧的 fire-and-forget 实现在写库失败时只留一行
 * error 日志，记录就此永久丢失；进程内也没有任何失败计数可供告警。
 *
 * 这里把写入收敛为一条有界队列：
 * - 写入失败按指数退避重试（带抖动，避免大量请求同时重试打满数据库）；
 * - 重试耗尽后写入死信表，保留人工补录的可能；
 * - 死信也写不进去时才计入「彻底丢失」；
 * - 全过程累计到 {@link OPERATION_LOG_STATS}，由指标系统导出。
 */

import { Logger } from "@nestjs/common";

import type {
  OperationLogPayload,
  OperationLogWriter,
} from "../interfaces/operation-log-writer";

/** 操作日志投递的进程内累计统计（进程重启后清零） */
export interface OperationLogStats {
  /** 成功写入在线表的条数 */
  written: number;
  /** 累计重试次数（一条记录可能贡献多次） */
  retries: number;
  /** 进入死信表的条数 */
  deadLettered: number;
  /** 彻底丢失的条数（队列满被丢弃，或死信写入也失败） */
  lost: number;
  /** 当前未完成的写入任务数 */
  pending: number;
}

/**
 * 全局共享的投递统计
 *
 * 拦截器由 Nest 按模块实例化，指标服务在 admin-api 包里读取，因此用模块级
 * 对象共享（与 {@link THROTTLER_FALLBACK_STATS} 同一模式）。
 */
export const OPERATION_LOG_STATS: OperationLogStats = {
  written: 0,
  retries: 0,
  deadLettered: 0,
  lost: 0,
  pending: 0,
};

/** 操作日志投递器选项（测试用于替换等待与随机源） */
export interface OperationLogDispatcherOptions {
  /** 最大尝试次数（含首次） */
  maxAttempts?: number;
  /** 首次重试等待基数（毫秒） */
  baseDelayMs?: number;
  /** 单次重试等待上限（毫秒） */
  maxDelayMs?: number;
  /** 未完成任务上限，防止数据库长时间不可用时内存无限增长 */
  maxPending?: number;
  /** 等待实现（测试可替换为立即返回） */
  sleep?: (ms: number) => Promise<void>;
  /** 抖动随机源，返回 [0, 1) */
  random?: () => number;
  /** 统计对象（测试可注入独立实例，避免污染全局） */
  stats?: OperationLogStats;
}

/**
 * 操作日志投递器
 *
 * 调用方只负责 {@link enqueue}，不阻塞请求；关闭时用 {@link drain} 等待
 * 已入队的记录完成重试 / 死信落库。
 */
export class OperationLogDispatcher {
  /** 默认最大尝试次数（含首次） */
  static readonly DEFAULT_MAX_ATTEMPTS = 3;
  /** 默认首次重试等待基数 */
  static readonly DEFAULT_BASE_DELAY_MS = 200;
  /** 默认单次重试等待上限 */
  static readonly DEFAULT_MAX_DELAY_MS = 5_000;
  /** 默认未完成任务上限 */
  static readonly DEFAULT_MAX_PENDING = 10_000;
  /**
   * 默认关闭等待上限
   *
   * 与 API 的优雅关闭窗口（`API_STOP_GRACE_PERIOD`，默认 45s）对齐并留出
   * 余量：数据库长时间不可用时不能把关闭流程拖到被 SIGKILL。
   */
  static readonly DEFAULT_SHUTDOWN_TIMEOUT_MS = 20_000;

  private readonly logger = new Logger(OperationLogDispatcher.name);
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxPending: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly stats: OperationLogStats;

  /** 未完成的投递任务（含重试与死信写入） */
  private readonly pending = new Set<Promise<void>>();

  constructor(
    private readonly writer: OperationLogWriter,
    options: OperationLogDispatcherOptions = {},
  ) {
    this.maxAttempts =
      options.maxAttempts ?? OperationLogDispatcher.DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs =
      options.baseDelayMs ?? OperationLogDispatcher.DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs =
      options.maxDelayMs ?? OperationLogDispatcher.DEFAULT_MAX_DELAY_MS;
    this.maxPending =
      options.maxPending ?? OperationLogDispatcher.DEFAULT_MAX_PENDING;
    this.sleep =
      options.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          // 不 unref：重试等待期间进程必须活着，否则审计记录会随进程退出丢失
          setTimeout(resolve, ms);
        }));
    this.random = options.random ?? Math.random;
    this.stats = options.stats ?? OPERATION_LOG_STATS;
  }

  /** 当前未完成的投递任务数 */
  get pendingCount(): number {
    return this.pending.size;
  }

  /**
   * 投递一条操作日志（不阻塞调用方）
   *
   * 队列满时直接丢弃并计入 lost：此时数据库通常已长时间不可用，继续堆积
   * 只会耗尽内存；丢弃行为必须可观测，不能静默。
   *
   * @param data - 已构建好的日志 payload
   */
  enqueue(data: OperationLogPayload): void {
    if (this.pending.size >= this.maxPending) {
      this.stats.lost += 1;
      this.logger.error(
        `操作日志队列已满（上限 ${this.maxPending}），丢弃一条记录`,
      );
      return;
    }

    const task = this.deliver(data);
    this.pending.add(task);
    this.stats.pending = this.pending.size;
    void task.then(
      () => this.remove(task),
      () => this.remove(task),
    );
  }

  /**
   * 等待所有已投递记录完成（含重试与死信写入）
   *
   * 用于应用关闭：不能在重试还没结束时退出进程。超过上限时停止等待并
   * 留下错误日志（剩余任务数），由部署的优雅关闭窗口强制退出。
   *
   * @param timeoutMs - 最长等待时间，默认 {@link DEFAULT_SHUTDOWN_TIMEOUT_MS}
   */
  async drain(
    timeoutMs: number = OperationLogDispatcher.DEFAULT_SHUTDOWN_TIMEOUT_MS,
  ): Promise<void> {
    if (this.pending.size === 0) return;

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      // 等待本身由未完成任务驱动；超时计时器不应单独阻止进程退出
      timer.unref?.();
    });

    await Promise.race([this.waitAll(), timeout]);
    if (timer) clearTimeout(timer);

    if (this.pending.size > 0) {
      this.logger.error(
        `应用关闭等待超时（${timeoutMs}ms），仍有 ${this.pending.size} 条操作日志未完成`,
      );
    }
  }

  /** 等待队列清空（等待期间可能有新任务加入） */
  private async waitAll(): Promise<void> {
    while (this.pending.size > 0) {
      await Promise.allSettled([...this.pending]);
    }
  }

  /** 任务结束后从队列移除并刷新 gauge */
  private remove(task: Promise<void>): void {
    this.pending.delete(task);
    this.stats.pending = this.pending.size;
  }

  /**
   * 投递单条记录：有限重试后转死信
   *
   * 本方法不抛出异常，确保 pending 中的 Promise 永远以 resolve 结束。
   */
  private async deliver(data: OperationLogPayload): Promise<void> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        await this.writer.write(data);
        this.stats.written += 1;
        return;
      } catch (error) {
        lastError = error;
        if (attempt < this.maxAttempts) {
          this.stats.retries += 1;
          await this.sleep(this.backoff(attempt));
        }
      }
    }

    const message = OperationLogDispatcher.errorMessage(lastError);

    try {
      await this.writer.writeDeadLetter(data, message, this.maxAttempts);
      this.stats.deadLettered += 1;
      this.logger.error(`操作日志写入失败，已转入死信表：${message}`);
    } catch (deadLetterError) {
      this.stats.lost += 1;
      this.logger.error(
        `操作日志死信写入失败，记录已丢失：${message}；死信错误：${OperationLogDispatcher.errorMessage(deadLetterError)}`,
      );
    }
  }

  /**
   * 指数退避 + 半程抖动
   *
   * 第 n 次重试的等待上限为 base * 2^(n-1)，实际取值在 [上限/2, 上限] 之间。
   *
   * @param attempt - 已失败的尝试次数（从 1 开始）
   */
  private backoff(attempt: number): number {
    const exponential = Math.min(
      this.maxDelayMs,
      this.baseDelayMs * 2 ** (attempt - 1),
    );
    return Math.round(exponential / 2 + this.random() * (exponential / 2));
  }

  /** 提取可读的错误信息 */
  private static errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}

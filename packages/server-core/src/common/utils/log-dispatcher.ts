/**
 * @file 通用日志可靠投递器
 *
 * 把「响应/认证链路只入队，后台可靠落库」收敛成一条有界队列：
 * - 写入失败按指数退避重试（带抖动，避免同时重试打满数据库）；
 * - 提供死信写入器时，重试耗尽后转存死信表，否则计入丢失；
 * - 可选本地 spool：投递前先原子落盘，在线表或死信确认后再删除，进程
 *   崩溃重启后重放未确认记录（at-least-once，确认后删除前崩溃可能重复）；
 * - 全过程累计到调用方传入的共享统计对象，由指标系统导出；
 * - 队列满时丢弃未落盘的新记录并计入丢失，避免数据库长时间不可用时耗尽
 *   内存；已落盘的记录保留在磁盘等待重启重放；
 * - 应用关闭时可用 {@link drain} 等待已入队记录完成。
 */

import { Logger } from "@nestjs/common";

/** 日志投递的进程内累计统计（进程重启后清零） */
export interface LogDeliveryStats {
  /** 成功写入在线表的条数 */
  written: number;
  /** 累计重试次数（一条记录可能贡献多次） */
  retries: number;
  /** 进入死信表的条数 */
  deadLettered: number;
  /** 彻底丢失的条数（队列满被丢弃，或重试耗尽后无法保存） */
  lost: number;
  /** 当前未完成的投递、落盘与重放任务数 */
  pending: number;
}

/** spool 相关的投递统计 */
export interface LogSpoolStats {
  /** 已写入本地 spool 的累计条数 */
  spooled: number;
  /** 进程启动时从本地 spool 重放的累计条数 */
  replayed: number;
  /** 本地 spool 落盘 / 读取 / 清理失败的累计次数 */
  spoolFailures: number;
  /** 当前仍保留在本地 spool 等待确认的记录数 */
  spoolPending: number;
}

/** 投递器可更新的统计字段（未启用 spool 的调用方可只传基础统计） */
export type LogDispatcherStats = LogDeliveryStats & Partial<LogSpoolStats>;

/** 一条待重放的持久化日志 */
export interface LogSpoolEntry<T> {
  /** spool 记录句柄，确认后用于删除 */
  id: string;
  /** 已还原类型的日志数据 */
  data: T;
}

/** 可选的本地持久化 spool 抽象（测试可替换） */
export interface LogSpool<T> {
  /** 持久化一条记录，返回可用于后续确认删除的 id */
  append(data: T): Promise<string>;
  /** 列出所有未确认记录（按写入时间顺序）；损坏文件应被隔离而不是抛错 */
  list(): Promise<LogSpoolEntry<T>[]>;
  /** 确认投递成功，删除对应记录；记录不存在时应幂等成功 */
  remove(id: string): Promise<void>;
}

/** 日志写入器需要实现的最小能力 */
export interface LogDispatcherWriter<T> {
  /** 写入在线表，失败时抛出异常以触发重试 */
  write(data: T): Promise<void>;
  /** 可选的死信写入能力；未提供时重试耗尽直接计入丢失 */
  writeDeadLetter?(data: T, error: string, attempts: number): Promise<void>;
}

/** 日志投递器选项（测试用于替换等待与随机源） */
export interface LogDispatcherOptions<T = unknown> {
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
  /** 统计对象（调用方传入共享实例，测试可注入独立实例） */
  stats?: LogDispatcherStats;
  /** 本地持久化 spool；不传时退化为纯内存投递（进程崩溃即丢） */
  spool?: LogSpool<T>;
  /** 日志类别名称，用于告警文案（如「操作日志」「登录日志」） */
  label?: string;
}

/**
 * 通用日志投递器
 *
 * 调用方只负责 {@link enqueue}，不阻塞请求；关闭时用 {@link drain} 等待
 * 已入队的记录完成重试 / 死信落库。
 */
export class LogDispatcher<T> {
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
   * 与 API 的优雅关闭窗口（`API_STOP_GRACE_PERIOD`，默认 60s = 请求超时 30s +
   * 并发 drain 20s + 10s 余量）对齐并留出余量：数据库长时间不可用时不能把
   * 关闭流程拖到被 SIGKILL。
   */
  static readonly DEFAULT_SHUTDOWN_TIMEOUT_MS = 20_000;

  private readonly logger = new Logger(LogDispatcher.name);
  private readonly label: string;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxPending: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly stats: LogDispatcherStats;
  private readonly spool: LogSpool<T> | undefined;
  private replayPromise?: Promise<void>;
  /** 是否正在扫描 / 重放 spool */
  private replayPending = false;

  /** 未完成的投递任务（含重试与死信写入） */
  private readonly pending = new Set<Promise<void>>();
  /** 正在落盘的 enqueue 任务（响应已返回也不代表已持久化） */
  private readonly pendingEnqueues = new Set<Promise<void>>();

  constructor(
    private readonly writer: LogDispatcherWriter<T>,
    options: LogDispatcherOptions<T> = {},
  ) {
    this.label = options.label ?? "日志";
    this.maxAttempts = options.maxAttempts ?? LogDispatcher.DEFAULT_MAX_ATTEMPTS;
    this.baseDelayMs =
      options.baseDelayMs ?? LogDispatcher.DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs = options.maxDelayMs ?? LogDispatcher.DEFAULT_MAX_DELAY_MS;
    this.maxPending = options.maxPending ?? LogDispatcher.DEFAULT_MAX_PENDING;
    this.sleep =
      options.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          // 不 unref：重试等待期间进程必须活着，否则审计记录会随进程退出丢失
          setTimeout(resolve, ms);
        }));
    this.random = options.random ?? Math.random;
    this.stats = options.stats ?? {
      written: 0,
      retries: 0,
      deadLettered: 0,
      lost: 0,
      pending: 0,
      ...(options.spool
        ? { spooled: 0, replayed: 0, spoolFailures: 0, spoolPending: 0 }
        : {}),
    };
    this.spool = options.spool;
    if (this.spool) {
      // 启动即重放上次进程遗留的未确认记录；drain / replay 共享同一个 Promise
      this.replayPromise = this.replayFromSpool();
    }
  }

  /** 当前未完成的投递、落盘与重放任务数 */
  get pendingCount(): number {
    return (
      this.pending.size + this.pendingEnqueues.size + (this.replayPending ? 1 : 0)
    );
  }

  /**
   * 投递一条日志（不阻塞调用方）
   *
   * 启用 spool 时先落盘再发起投递；落盘失败则降级为内存投递并计入
   * spoolFailures。队列满时：无 spool 的记录计入 lost；有 spool 的记录
   * 保留在磁盘上等待重启重放，不计丢失。
   *
   * `await enqueue` 仅保证记录已完成落盘并进入投递流程，不等待写库结果。
   *
   * @param data - 已构建好的日志 payload
   */
  async enqueue(data: T): Promise<void> {
    if (!this.spool) {
      this.startDelivery(data);
      return;
    }

    const spool = this.spool;
    const enqueueTask = (async () => {
      let spoolId: string | undefined;
      try {
        spoolId = await spool.append(data);
        this.stats.spooled = (this.stats.spooled ?? 0) + 1;
        this.stats.spoolPending = (this.stats.spoolPending ?? 0) + 1;
      } catch (error) {
        this.stats.spoolFailures = (this.stats.spoolFailures ?? 0) + 1;
        this.logger.error(
          `${this.label}写入本地 spool 失败，降级为内存投递：${LogDispatcher.errorMessage(error)}`,
        );
      }
      this.startDelivery(data, spoolId);
    })();
    this.pendingEnqueues.add(enqueueTask);
    this.syncPendingGauge();
    try {
      await enqueueTask;
    } finally {
      this.pendingEnqueues.delete(enqueueTask);
      this.syncPendingGauge();
    }
  }

  /**
   * 等待启动时的 spool 重放完成（无 spool 时立即 resolve）
   *
   * 重放失败不会 reject：list 失败的记录保持原样，留待下次启动。
   */
  replay(): Promise<void> {
    return this.replayPromise ?? Promise.resolve();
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
    timeoutMs: number = LogDispatcher.DEFAULT_SHUTDOWN_TIMEOUT_MS,
  ): Promise<void> {
    if (
      this.pending.size === 0 &&
      this.pendingEnqueues.size === 0 &&
      !this.replayPending
    ) {
      return;
    }

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      // 等待本身由未完成任务驱动；超时计时器不应单独阻止进程退出
      timer.unref?.();
    });

    await Promise.race([this.waitForCompletion(), timeout]);
    if (timer) clearTimeout(timer);

    if (
      this.pending.size > 0 ||
      this.pendingEnqueues.size > 0 ||
      this.replayPending
    ) {
      this.logger.error(
        `应用关闭等待超时（${timeoutMs}ms），仍有 ${this.pendingCount} 项${this.label}任务未完成`,
      );
    }
  }

  /** 等待重放、在途落盘与投递任务全部完成 */
  private async waitForCompletion(): Promise<void> {
    await this.replayPromise;
    while (this.pendingEnqueues.size > 0 || this.pending.size > 0) {
      await Promise.allSettled([...this.pendingEnqueues, ...this.pending]);
    }
  }

  /** 实际发起一条记录的投递，队列满时按是否已落盘决定保留或丢弃 */
  private startDelivery(data: T, spoolId?: string): void {
    if (this.pending.size >= this.maxPending) {
      if (spoolId) {
        this.logger.error(
          `${this.label}队列已满（上限 ${this.maxPending}），记录保留在本地 spool 等待重启后重放`,
        );
      } else {
        this.stats.lost += 1;
        this.logger.error(
          `${this.label}队列已满（上限 ${this.maxPending}），丢弃一条记录`,
        );
      }
      return;
    }

    const task = this.deliver(data, spoolId);
    this.pending.add(task);
    this.syncPendingGauge();
    void task.then(
      () => this.remove(task),
      () => this.remove(task),
    );
  }

  /** 任务结束后从队列移除并刷新 gauge */
  private remove(task: Promise<void>): void {
    this.pending.delete(task);
    this.syncPendingGauge();
  }

  /** 刷新待处理任务数 gauge */
  private syncPendingGauge(): void {
    this.stats.pending =
      this.pending.size + this.pendingEnqueues.size + (this.replayPending ? 1 : 0);
  }

  /** 启动时扫描 spool 并把未确认记录重新放入投递队列 */
  private async replayFromSpool(): Promise<void> {
    const spool = this.spool;
    if (!spool) return;
    this.replayPending = true;
    this.syncPendingGauge();
    try {
      let entries: LogSpoolEntry<T>[];
      try {
        entries = await spool.list();
      } catch (error) {
        this.stats.spoolFailures = (this.stats.spoolFailures ?? 0) + 1;
        this.logger.error(
          `读取本地${this.label} spool 失败，未重放的记录保留在磁盘等待下次启动：${LogDispatcher.errorMessage(error)}`,
        );
        return;
      }
      if (entries.length === 0) return;
      this.stats.replayed = (this.stats.replayed ?? 0) + entries.length;
      this.stats.spoolPending = (this.stats.spoolPending ?? 0) + entries.length;
      for (const entry of entries) {
        this.startDelivery(entry.data, entry.id);
      }
    } finally {
      this.replayPending = false;
      this.syncPendingGauge();
    }
  }

  /** 投递确认后删除 spool 记录；删除失败只记错误，重启后可能重复投递 */
  private async acknowledgeSpool(spoolId?: string): Promise<void> {
    const spool = this.spool;
    if (!spoolId || !spool) return;
    try {
      await spool.remove(spoolId);
      this.stats.spoolPending = Math.max(0, (this.stats.spoolPending ?? 0) - 1);
    } catch (error) {
      this.stats.spoolFailures = (this.stats.spoolFailures ?? 0) + 1;
      this.logger.error(
        `${this.label}已投递但清理本地 spool 失败（重启后可能重复投递）：${LogDispatcher.errorMessage(error)}`,
      );
    }
  }

  /**
   * 投递单条记录：有限重试后转死信，或直接计入丢失
   *
   * 本方法不抛出异常，确保 pending 中的 Promise 永远以 resolve 结束。
   */
  private async deliver(data: T, spoolId?: string): Promise<void> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      try {
        await this.writer.write(data);
      } catch (error) {
        lastError = error;
        if (attempt < this.maxAttempts) {
          this.stats.retries += 1;
          await this.sleep(this.backoff(attempt));
        }
        continue;
      }
      this.stats.written += 1;
      await this.acknowledgeSpool(spoolId);
      return;
    }

    const message = LogDispatcher.errorMessage(lastError);

    if (this.writer.writeDeadLetter) {
      try {
        await this.writer.writeDeadLetter(data, message, this.maxAttempts);
      } catch (deadLetterError) {
        const deadLetterMessage = LogDispatcher.errorMessage(deadLetterError);
        if (spoolId) {
          this.logger.error(
            `${this.label}死信写入失败，记录保留在本地 spool 等待重启后重放：${message}；死信错误：${deadLetterMessage}`,
          );
        } else {
          this.stats.lost += 1;
          this.logger.error(
            `${this.label}死信写入失败，记录已丢失：${message}；死信错误：${deadLetterMessage}`,
          );
        }
        return;
      }
      this.stats.deadLettered += 1;
      this.logger.error(`${this.label}写入失败，已转入死信表：${message}`);
      await this.acknowledgeSpool(spoolId);
      return;
    }

    if (spoolId) {
      this.logger.error(
        `${this.label}写入失败，重试耗尽，记录保留在本地 spool 等待重启后重放：${message}`,
      );
      return;
    }

    this.stats.lost += 1;
    this.logger.error(`${this.label}写入失败，重试耗尽，记录已丢失：${message}`);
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

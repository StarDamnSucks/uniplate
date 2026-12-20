/**
 * @file 日志批量清理后台任务服务
 *
 * 批量清理的归档/删除耗时不可控，且在请求超时后中间件无法取消执行。
 * 本服务把清理任务从请求链路剥离：入队后立即返回任务 ID，归档在后台
 * 按批执行，期间持续记录进度供轮询。
 *
 * 任务状态同时保存在进程内存与 Redis（多副本可查询，24 小时过期）；
 * Redis 故障时降级为仅内存状态——任务仍会执行，只是跨副本不可见。
 */
import { randomUUID } from "node:crypto";

import {
  HttpException,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from "@nestjs/common";
import { REDIS_KEYS } from "@uniplate/contracts";
import { RedisService, runInJobSpan } from "@uniplate/server-core";

import type {
  LogCleanupTaskAcceptedDto,
  LogCleanupTaskRecord,
  LogCleanupTaskResponseDto,
} from "./dto/log-cleanup-task.dto";
import type { LogDomain } from "./log-retention.types";

/** 后台任务进度回调载荷（每完成一批回调一次，数值为累计值） */
export interface LogCleanupTaskProgress {
  /** 已归档并移出在线表的条数（累计） */
  deleted: number;
  /** 已写入归档表的条数（累计） */
  inserted: number;
  /** 已完成的批次数（从 1 开始） */
  batch: number;
}

/** 后台任务执行结果 */
export interface LogCleanupTaskExecutionResult {
  /** 归档并移出在线表的条数 */
  deleted: number;
  /** 已写入归档表的条数 */
  inserted: number;
  /** 是否达到单轮最大批次上限 */
  truncated: boolean;
  /** 是否存在主键冲突未归档的记录 */
  conflicted: boolean;
}

/** 入队参数 */
export interface LogCleanupTaskInput {
  /** 日志域 */
  domain: LogDomain;
  /** 发起人用户 ID */
  userId: string;
  /** 实际执行清理的逻辑，由调用方注入（便于测试与复用） */
  execute: (
    onProgress: (progress: LogCleanupTaskProgress) => void,
  ) => Promise<LogCleanupTaskExecutionResult>;
}

/** 任务调度器（默认 setImmediate，测试可注入同步/手动调度） */
export type LogCleanupTaskScheduler = (callback: () => void) => void;

@Injectable()
export class LogCleanupTaskService implements OnModuleDestroy {
  private readonly logger = new Logger(LogCleanupTaskService.name);

  /** Redis 中任务状态的 key 前缀 */
  static readonly TASK_KEY_PREFIX = REDIS_KEYS.LOG_CLEANUP_TASK;

  /** 任务状态保留时长（秒） */
  static readonly TASK_TTL_SECONDS = 24 * 60 * 60;

  /** 任务状态：本副本内存中的最新记录 */
  private readonly tasks = new Map<string, LogCleanupTaskRecord>();

  /** 每个任务的 Redis 写入链，保证异步进度更新按顺序落盘 */
  private readonly persistChains = new Map<string, Promise<void>>();

  /** 调度器：默认把执行推迟到下一个事件循环，不阻塞当前请求 */
  private readonly schedule: LogCleanupTaskScheduler;

  /** 应用是否正在关闭 */
  private closed = false;

  constructor(
    private readonly redis: RedisService,
    @Optional() schedule?: LogCleanupTaskScheduler,
  ) {
    this.schedule =
      schedule ??
      ((callback) => {
        const timer = setImmediate(callback);
        timer.unref?.();
      });
  }

  /** 应用关闭：不再启动尚未执行的排队任务 */
  onModuleDestroy(): void {
    this.closed = true;
  }

  /**
   * 提交后台清理任务并立即返回任务 ID
   *
   * 只等待一次任务状态写入（Redis 异常会快速降级），不等待归档执行。
   *
   * @param input - 日志域、发起人与清理执行逻辑
   * @returns 任务受理响应（任务 ID）
   */
  async enqueue(
    input: LogCleanupTaskInput,
  ): Promise<LogCleanupTaskAcceptedDto> {
    const taskId = randomUUID();
    const now = new Date().toISOString();
    const record: LogCleanupTaskRecord = {
      taskId,
      userId: input.userId,
      domain: input.domain,
      status: "queued",
      deleted: 0,
      truncated: false,
      conflicted: false,
      error: null,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      updatedAt: Date.now(),
    };
    this.tasks.set(taskId, record);
    this.scheduleExpiry(taskId);
    // 先写入初始状态再异步执行，避免查询方在首条进度落盘前查不到任务
    await this.persist(record);

    this.schedule(() => {
      void this.run(taskId, input);
    });
    return { taskId };
  }

  /**
   * 查询任务状态
   *
   * 仅发起人本人或管理员可见；不存在、已过期或不可见统一返回 null，
   * 避免泄露其他用户的任务是否存在。
   *
   * @param taskId - 任务 ID
   * @param viewer - 查询人（用户 ID 与是否管理员）
   * @returns 任务状态；不可见时返回 null
   */
  async getTask(
    taskId: string,
    viewer: { userId: string; isAdmin: boolean },
  ): Promise<LogCleanupTaskResponseDto | null> {
    const record = await this.loadRecord(taskId);
    if (!record) return null;
    if (!viewer.isAdmin && record.userId !== viewer.userId) return null;
    return this.toResponse(record);
  }

  /** 后台执行任务并记录状态 */
  private async run(taskId: string, input: LogCleanupTaskInput): Promise<void> {
    const record = this.tasks.get(taskId);
    if (!record) return;

    try {
      await runInJobSpan(
        {
          name: "log-cleanup",
          type: "background",
          // taskId 即本次执行的 run id，接口返回与日志可直接对齐
          runId: taskId,
          attributes: { "log.domain": input.domain },
        },
        async () => {
          if (this.closed) {
            this.touch(taskId, {
              status: "failed",
              error: "应用正在关闭，任务未执行，请稍后重试",
              finishedAt: new Date().toISOString(),
            });
            return;
          }

          this.touch(taskId, {
            status: "running",
            startedAt: new Date().toISOString(),
          });

          try {
            const result = await input.execute((progress) => {
              this.touch(taskId, { deleted: progress.deleted });
            });
            this.touch(taskId, {
              status: "completed",
              deleted: result.deleted,
              truncated: result.truncated,
              conflicted: result.conflicted,
              finishedAt: new Date().toISOString(),
            });
            if (result.truncated) {
              this.logger.warn(
                `日志清理任务 ${taskId} 达到最大批次上限，可能仍有积压`,
              );
            }
          } catch (error) {
            const message = this.describeError(error);
            this.logger.error(
              `日志清理任务 ${taskId} 执行失败：${message}`,
              error instanceof Error ? error.stack : String(error),
            );
            this.touch(taskId, {
              status: "failed",
              error: message,
              finishedAt: new Date().toISOString(),
            });
            // 让 job span 记录失败状态；错误与任务状态已落盘
            throw error;
          }
        },
      );
    } catch {
      // 失败态已写入任务记录并输出日志，这里避免后台调度的未处理拒绝
    }
  }

  /** 提取可展示给调用方的失败原因；非 HTTP 异常不暴露内部细节 */
  private describeError(error: unknown): string {
    if (error instanceof HttpException) {
      const response = error.getResponse();
      if (typeof response === "string") return response;
      if (response && typeof response === "object") {
        const message = (response as { message?: unknown }).message;
        if (typeof message === "string") return message;
        if (Array.isArray(message)) return message.map(String).join("; ");
      }
      return error.message;
    }
    return "日志清理失败，请稍后重试";
  }

  /** 更新内存状态并入队持久化 */
  private touch(taskId: string, patch: Partial<LogCleanupTaskRecord>): void {
    const record = this.tasks.get(taskId);
    if (!record) return;
    Object.assign(record, patch, { updatedAt: Date.now() });
    void this.persist(record);
  }

  /** 读取任务记录：本副本内存优先，未命中再读 Redis */
  private async loadRecord(
    taskId: string,
  ): Promise<LogCleanupTaskRecord | null> {
    const local = this.tasks.get(taskId);
    if (local) return local;

    const key = LogCleanupTaskService.TASK_KEY_PREFIX + taskId;
    let raw: string | null = null;
    try {
      raw = await this.redis.get(key);
    } catch (error) {
      this.logger.warn(
        `读取日志清理任务 ${taskId} 失败：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw) as Partial<LogCleanupTaskRecord> | null;
      if (
        !parsed ||
        typeof parsed.taskId !== "string" ||
        typeof parsed.userId !== "string" ||
        typeof parsed.domain !== "string" ||
        typeof parsed.status !== "string"
      ) {
        return null;
      }
      return parsed as LogCleanupTaskRecord;
    } catch {
      return null;
    }
  }

  /**
   * 串行持久化任务状态快照
   *
   * 进度回调可能在前一次写入完成前再次触发，串行写入避免较旧快照覆盖新状态。
   * 写入失败只记录告警并继续，任务状态仍在内存中可用。
   */
  private persist(record: LogCleanupTaskRecord): Promise<void> {
    const taskId = record.taskId;
    const key = LogCleanupTaskService.TASK_KEY_PREFIX + taskId;
    const payload = JSON.stringify(record);
    const previous = this.persistChains.get(taskId) ?? Promise.resolve();
    const next = previous.then(async () => {
      try {
        await this.redis.set(
          key,
          payload,
          LogCleanupTaskService.TASK_TTL_SECONDS,
        );
      } catch (error) {
        this.logger.warn(
          `持久化日志清理任务 ${taskId} 状态失败，降级为内存状态：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });
    this.persistChains.set(taskId, next);
    void next.finally(() => {
      if (this.persistChains.get(taskId) === next) {
        this.persistChains.delete(taskId);
      }
    });
    return next;
  }

  /** 任务状态过期后清理内存，避免 Map 无限增长 */
  private scheduleExpiry(taskId: string): void {
    const timer = setTimeout(() => {
      this.tasks.delete(taskId);
    }, LogCleanupTaskService.TASK_TTL_SECONDS * 1000);
    timer.unref?.();
  }

  /** 构造对外响应，剔除发起人 ID 与内部时间戳 */
  private toResponse(record: LogCleanupTaskRecord): LogCleanupTaskResponseDto {
    return {
      taskId: record.taskId,
      domain: record.domain,
      status: record.status,
      deleted: record.deleted,
      truncated: record.truncated,
      conflicted: record.conflicted,
      error: record.error,
      createdAt: record.createdAt,
      startedAt: record.startedAt,
      finishedAt: record.finishedAt,
    };
  }
}

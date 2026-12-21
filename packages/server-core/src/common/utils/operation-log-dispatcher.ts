/**
 * @file 操作日志可靠投递
 *
 * 操作日志在响应之后异步写入。旧实现在写库失败时只留一行 error 日志，记录
 * 就此永久丢失；进程内也没有任何失败计数可供告警。
 *
 * 具体的有界队列、指数退避重试、死信与可选本地 spool 持久化由通用
 * {@link LogDispatcher} 提供；操作日志在此基础上固定统计对象与告警名称。
 */

import type {
  OperationLogPayload,
  OperationLogWriter,
} from "../interfaces/operation-log-writer";
import {
  LogDispatcher,
  type LogDeliveryStats,
  type LogDispatcherOptions,
  type LogSpoolStats,
} from "./log-dispatcher";

/** 操作日志投递的进程内累计统计（进程重启后清零） */
export interface OperationLogStats extends LogDeliveryStats, LogSpoolStats {}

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
  spooled: 0,
  replayed: 0,
  spoolFailures: 0,
  spoolPending: 0,
};

/** 操作日志投递器选项（测试用于替换等待与随机源） */
export interface OperationLogDispatcherOptions
  extends Omit<LogDispatcherOptions<OperationLogPayload>, "stats" | "label"> {
  /** 统计对象（测试可注入独立实例，避免污染全局） */
  stats?: OperationLogStats;
}

/**
 * 操作日志投递器
 *
 * 调用方只负责 {@link enqueue}，不阻塞请求；关闭时用 {@link drain} 等待
 * 已入队的记录完成重试 / 死信落库 / spool 重放。
 */
export class OperationLogDispatcher extends LogDispatcher<OperationLogPayload> {
  /** 默认最大尝试次数（含首次） */
  static override readonly DEFAULT_MAX_ATTEMPTS = LogDispatcher.DEFAULT_MAX_ATTEMPTS;
  /** 默认首次重试等待基数 */
  static override readonly DEFAULT_BASE_DELAY_MS = LogDispatcher.DEFAULT_BASE_DELAY_MS;
  /** 默认单次重试等待上限 */
  static override readonly DEFAULT_MAX_DELAY_MS = LogDispatcher.DEFAULT_MAX_DELAY_MS;
  /** 默认未完成任务上限 */
  static override readonly DEFAULT_MAX_PENDING = LogDispatcher.DEFAULT_MAX_PENDING;
  /**
   * 默认关闭等待上限
   *
   * 与 API 的优雅关闭窗口（`API_STOP_GRACE_PERIOD`，默认 60s = 请求超时 30s +
   * 并发 drain 20s + 10s 余量）对齐并留出余量：数据库长时间不可用时不能把
   * 关闭流程拖到被 SIGKILL。
   */
  static override readonly DEFAULT_SHUTDOWN_TIMEOUT_MS =
    LogDispatcher.DEFAULT_SHUTDOWN_TIMEOUT_MS;

  constructor(
    writer: OperationLogWriter,
    options: OperationLogDispatcherOptions = {},
  ) {
    super(writer, {
      ...options,
      stats: options.stats ?? OPERATION_LOG_STATS,
      label: "操作日志",
    });
  }
}

/**
 * @file Redis 降级日志节流器
 *
 * Redis 故障是「所有请求都受影响」的事件：每个请求都打一条 warn 会在
 * 几分钟内淹没日志系统，反而掩盖真正的错误。这里统一节流策略：
 * - 连接类错误：首次立即记录，之后每个间隔最多一条，并带上累计次数；
 * - 非连接类错误（Lua 脚本、数据类型、序列化等）：每次都记录，不节流；
 * - 恢复后的第一次成功操作记录一条恢复日志。
 */

import { Logger } from "@nestjs/common";

/** 连接类故障日志的默认最小间隔（毫秒） */
export const REDIS_DEGRADED_LOG_INTERVAL_MS = 60_000;

/** 表示 Redis 不可达/连接中断的错误码 */
const CONNECTION_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

/** 表示 Redis 不可用的错误名（ioredis 重试上限） */
const CONNECTION_ERROR_NAMES = new Set(["MaxRetriesPerRequestError"]);

/** 错误消息中代表连接不可用的特征 */
const CONNECTION_ERROR_MESSAGE_PATTERN =
  /(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|Connection is closed|Stream isn't writeable|max retries per request|Redis is loading|CLUSTERDOWN|MASTERDOWN|LOADING)/i;

/**
 * 判断错误是否属于「Redis 连接不可用」
 *
 * 只有这类错误会被节流；Lua 脚本错误、WRONGTYPE 等数据错误必须每次记录，
 * 否则真正的 bug 会被故障期间的合并日志吞掉。
 */
export function isRedisConnectionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, code, message } = error as {
    name?: string;
    code?: string;
    message?: string;
  };
  if (name && CONNECTION_ERROR_NAMES.has(name)) return true;
  if (code && CONNECTION_ERROR_CODES.has(code)) return true;
  return (
    typeof message === "string" &&
    CONNECTION_ERROR_MESSAGE_PATTERN.test(message)
  );
}

/** 提取错误消息，兼容非 Error 抛出值 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Redis 降级日志节流器
 *
 * 每个调用方持有一个实例（一个进程内通常只有少数几个），实例内维护
 * 故障窗口状态。线程安全由 Node.js 单线程保证。
 */
export class RedisDegradedLogger {
  /** 故障开始时间；null 表示当前未处于降级状态 */
  private degradedSince: number | null = null;
  /** 上次输出连接类日志的时间 */
  private lastLogAt = 0;
  /** 上次输出日志之后被合并的失败次数 */
  private suppressed = 0;

  constructor(
    private readonly logger: Logger,
    private readonly intervalMs: number = REDIS_DEGRADED_LOG_INTERVAL_MS,
  ) {}

  /**
   * 记录一次 Redis 操作失败
   *
   * @param message - 业务上下文（哪条路径降级了）
   * @param error - 原始错误，用于判断是否连接类故障并附在日志后
   */
  failure(message: string, error: unknown): void {
    const detail = errorMessage(error);
    if (!isRedisConnectionError(error)) {
      // 非连接类错误：Lua、数据格式等，每次都要能看到
      this.logger.warn(message, detail);
      return;
    }

    const now = Date.now();
    if (this.degradedSince === null) {
      this.degradedSince = now;
      this.lastLogAt = now;
      this.suppressed = 0;
      this.logger.warn(
        `${message}（Redis 连接不可用，同类日志每 ${Math.round(this.intervalMs / 1000)}s 最多一条）`,
        detail,
      );
      return;
    }

    this.suppressed += 1;
    if (now - this.lastLogAt < this.intervalMs) return;

    const elapsedSeconds = Math.round((now - this.lastLogAt) / 1000);
    this.logger.warn(
      `${message}（Redis 仍不可用，过去 ${elapsedSeconds}s 内累计 ${this.suppressed} 次失败）`,
      detail,
    );
    this.lastLogAt = now;
    this.suppressed = 0;
  }

  /** 记录一次 Redis 操作成功；只有从故障恢复时才输出一条日志 */
  success(): void {
    if (this.degradedSince === null) return;
    const elapsedSeconds = Math.round((Date.now() - this.degradedSince) / 1000);
    this.degradedSince = null;
    this.suppressed = 0;
    this.logger.log(`Redis 连接已恢复（故障持续约 ${elapsedSeconds}s）`);
  }
}

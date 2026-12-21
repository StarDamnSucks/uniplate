/**
 * @file 日志保留调度状态与窗口抢占
 *
 * 状态键记录最近成功/失败窗口，用于启动时检测错过补跑和展示跨重启统计；
 * 窗口抢占键（SET NX EX）保证多实例在同一调度窗口只执行一次。
 *
 * Redis 故障时不阻断归档：读取视为无历史、抢占降级放行，正确性仍由
 * 归档 SQL 的行锁与幂等写入兜底（见 docs/database/log-archive-lock-decision.md）。
 */

import { randomUUID } from "node:crypto";
import { Logger } from "@nestjs/common";
import { REDIS_KEYS } from "@uniplate/contracts";
import { RedisService } from "@uniplate/server-core";

/** 状态键：JSON 序列化的 LogRetentionState */
export const LOG_RETENTION_STATE_KEY = REDIS_KEYS.LOG_RETENTION_STATE;

/** 窗口抢占键前缀 */
export const LOG_RETENTION_CLAIM_PREFIX = REDIS_KEYS.LOG_RETENTION_CLAIM;

/**
 * 窗口抢占租约（秒）
 *
 * 成功后由持久化的 lastSuccessWindow 阻止重复执行，短租约只用于兜底
 * 失败/崩溃实例的锁；失败时服务会主动释放，便于其他实例或下次启动重试。
 */
export const LOG_RETENTION_CLAIM_TTL_SECONDS = 60 * 60;

/** 比较持有者 token 后再删除，避免误删他人的窗口抢占 */
const RELEASE_CLAIM_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/** 窗口标识格式 */
const WINDOW_KEY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** 持久化的日志保留调度状态 */
export interface LogRetentionState {
  /** 状态结构版本 */
  version: 1;
  /** 最近一次完整成功对应的调度窗口（YYYY-MM-DD） */
  lastSuccessWindow?: string;
  /** 最近一次完整成功完成的毫秒时间戳 */
  lastSuccessAtMs?: number;
  /** 最近一次最终失败对应的调度窗口 */
  lastFailureWindow?: string;
  /** 最近一次最终失败的毫秒时间戳 */
  lastFailureAtMs?: number;
  /** 最近一次最终失败的消息（截断保存） */
  lastFailureMessage?: string;
}

/** 抢占结果 */
export interface WindowClaim {
  /** 是否获得本窗口执行权（Redis 故障时降级为 true） */
  claimed: boolean;
  /** 成功抢占时的持有者 token；降级放行或抢占失败时为 null */
  token: string | null;
}

/** 错误转可读文本（监控状态只保留短消息） */
function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class LogRetentionStateStore {
  private readonly logger = new Logger(LogRetentionStateStore.name);

  constructor(private readonly redis: RedisService) {}

  /**
   * 读取持久化状态
   *
   * 键不存在、JSON 损坏或字段非法时都返回 null（按无历史状态处理）；
   * Redis 异常同样返回 null，不阻断归档。
   */
  async load(): Promise<LogRetentionState | null> {
    try {
      const raw = await this.redis.get(LOG_RETENTION_STATE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) return null;
      const value = parsed as Partial<LogRetentionState>;
      if (value.lastSuccessWindow !== undefined) {
        if (
          typeof value.lastSuccessWindow !== "string" ||
          !WINDOW_KEY_PATTERN.test(value.lastSuccessWindow) ||
          typeof value.lastSuccessAtMs !== "number" ||
          !Number.isFinite(value.lastSuccessAtMs)
        ) {
          return null;
        }
      }
      const hasSuccess =
        typeof value.lastSuccessWindow === "string" &&
        typeof value.lastSuccessAtMs === "number";
      const hasFailure =
        typeof value.lastFailureWindow === "string" &&
        WINDOW_KEY_PATTERN.test(value.lastFailureWindow) &&
        typeof value.lastFailureAtMs === "number" &&
        Number.isFinite(value.lastFailureAtMs);
      if (!hasSuccess && !hasFailure) {
        return null;
      }
      const state: LogRetentionState = {
        version: 1,
      };
      if (hasSuccess) {
        state.lastSuccessWindow = value.lastSuccessWindow as string;
        state.lastSuccessAtMs = value.lastSuccessAtMs as number;
      }
      if (
        typeof value.lastFailureWindow === "string" &&
        WINDOW_KEY_PATTERN.test(value.lastFailureWindow)
      ) {
        state.lastFailureWindow = value.lastFailureWindow;
      }
      if (
        typeof value.lastFailureAtMs === "number" &&
        Number.isFinite(value.lastFailureAtMs)
      ) {
        state.lastFailureAtMs = value.lastFailureAtMs;
      }
      if (typeof value.lastFailureMessage === "string") {
        state.lastFailureMessage = value.lastFailureMessage;
      }
      return state;
    } catch (error) {
      this.logger.warn(
        `读取日志保留调度状态失败，按无历史状态继续：${toErrorMessage(error)}`,
      );
      return null;
    }
  }

  /**
   * 保存持久化状态；失败只告警，不影响归档结果
   *
   * @param state - 要保存的状态
   */
  async save(state: LogRetentionState): Promise<void> {
    try {
      await this.redis.set(LOG_RETENTION_STATE_KEY, JSON.stringify(state));
    } catch (error) {
      this.logger.warn(
        `保存日志保留调度状态失败：${toErrorMessage(error)}`,
      );
    }
  }

  /**
   * 抢占一个调度窗口的执行权
   *
   * 使用 Redis `SET key token EX ttl NX` 原子抢占。Redis 不可用时降级放行
   * （token 为 null），依靠归档 SQL 的行锁与幂等写入保证数据正确。
   *
   * @param windowKey - 窗口标识 YYYY-MM-DD
   * @param ttlSeconds - 租约秒数
   */
  async claimWindow(
    windowKey: string,
    ttlSeconds: number = LOG_RETENTION_CLAIM_TTL_SECONDS,
  ): Promise<WindowClaim> {
    const key = `${LOG_RETENTION_CLAIM_PREFIX}${windowKey}`;
    const token = randomUUID();
    try {
      const result = await this.redis
        .getClient()
        .set(key, token, "EX", ttlSeconds, "NX");
      if (result === "OK") {
        return { claimed: true, token };
      }
      return { claimed: false, token: null };
    } catch (error) {
      this.logger.warn(
        `抢占日志保留窗口 ${windowKey} 失败，降级为依赖数据库行锁：${toErrorMessage(error)}`,
      );
      return { claimed: true, token: null };
    }
  }

  /**
   * 释放本实例持有的窗口抢占；token 为空（降级放行）时不操作
   *
   * @param windowKey - 窗口标识 YYYY-MM-DD
   * @param token - claimWindow 返回的持有者 token
   */
  async releaseClaim(
    windowKey: string,
    token: string | null,
  ): Promise<void> {
    if (!token) return;
    const key = `${LOG_RETENTION_CLAIM_PREFIX}${windowKey}`;
    try {
      await this.redis.getClient().eval(RELEASE_CLAIM_LUA, 1, key, token);
    } catch (error) {
      this.logger.warn(
        `释放日志保留窗口 ${windowKey} 抢占失败：${toErrorMessage(error)}`,
      );
    }
  }
}

/**
 * @file 日志保留与归档配置
 *
 * 这些变量同时被 HTTP 入口的全局 env 校验（`apps/admin-api/src/config/env.ts`）
 * 和业务层的归档任务（`packages/system-core/src/log`）读取。schema 定义放在
 * server-core：入口用 spread 合并进全局 schema，业务层直接解析，避免两处
 * 各写一份取值范围与默认值而漂移。
 */

import { z } from "zod";

/** 将空字符串环境变量视为未设置，兼容 compose 的空默认值 */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

/** 可选的 "true"/"false" 字符串（空值视为未设置） */
const optionalBooleanString = z.preprocess(
  emptyToUndefined,
  z.enum(["true", "false"]).optional(),
);

/**
 * 判断是否为合法的 IANA 时区名
 *
 * 非法时区会让定时任务注册失败或静默回退 UTC，必须在解析阶段拒绝。
 * 用 Intl 校验与 Node 运行期使用的是同一套时区数据。
 */
function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** 日志保留与归档配置的共享 schema */
export const logEnvSchema = z.object({
  /** 日志保留天数（默认 180；显式设为 0 表示不自动归档） */
  LOG_RETENTION_DAYS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).optional(),
  ),
  /** 归档表保留天数（默认 365；显式设为 0 表示不清理归档表） */
  LOG_ARCHIVE_RETENTION_DAYS: z.preprocess(
    emptyToUndefined,
    z.coerce.number().int().min(0).optional(),
  ),
  /** 日志归档单批条数 */
  LOG_ARCHIVE_BATCH_SIZE: z.coerce.number().int().min(1).max(50000).optional(),
  /** 每类日志归档最大批次数 */
  LOG_ARCHIVE_MAX_BATCHES: z.coerce.number().int().min(1).max(1000).optional(),
  /** 日志保留定时任务的时区（IANA 名称；默认值由业务层决定） */
  LOG_RETENTION_TIMEZONE: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine(isValidTimeZone, "LOG_RETENTION_TIMEZONE 必须是合法的 IANA 时区名")
      .optional(),
  ),
  /** 归档锁不可用时是否跳过归档（true/false；默认降级执行） */
  LOG_ARCHIVE_REQUIRE_LOCK: optionalBooleanString,
  /** 操作日志本地持久化 spool 目录；off/false/disabled 关闭，空值按 NODE_ENV 决定默认 */
  OPERATION_LOG_SPOOL_DIR: z.preprocess(
    emptyToUndefined,
    z.string().trim().optional(),
  ),
});

/** 日志保留与归档配置 */
export type LogEnv = z.infer<typeof logEnvSchema>;

/**
 * 解析日志保留与归档配置
 *
 * @param source - 环境变量来源，默认 `process.env`（测试可注入）
 * @returns 校验后的配置
 * @throws 取值范围或格式非法时抛出错误
 */
export function getLogEnv(source: NodeJS.ProcessEnv = process.env): LogEnv {
  return logEnvSchema.parse(source);
}

/**
 * @file 按运行环境装配错误上报器
 *
 * 只有 NODE_ENV=production（staging 同样以 production 运行）且显式配置
 * SENTRY_DSN 时才启用；development/test 即使误配 DSN 也不会外发。
 */

import { NOOP_ERROR_REPORTER, type ErrorReporter } from "@uniplate/server-core";
import { parseSentryDsn } from "@/config/sentry-dsn";
import {
  SentryErrorReporter,
  type SentryLogger,
  type SentryTransport,
} from "./sentry-reporter";
import { SentryHttpTransport } from "./sentry-transport";

/** 创建错误上报器的配置 */
export interface CreateErrorReporterOptions {
  /** 当前 NODE_ENV；只有 production 启用 */
  nodeEnv: string;
  /** Sentry/GlitchTip DSN；留空则关闭 */
  dsn?: string | undefined;
  /** 上报环境（默认沿用 NODE_ENV；staging 建议显式设为 staging） */
  environment?: string | undefined;
  /** 上报 release（建议使用 commit SHA / 镜像版本） */
  release?: string | undefined;
  /** 测试可注入的 transport */
  transport?: SentryTransport | undefined;
  /** 可注入的告警日志器 */
  logger?: SentryLogger | undefined;
}

/**
 * 按配置创建错误上报器
 *
 * @param options - 运行环境、DSN、环境名与 release
 * @returns production 且 DSN 合法时返回 Sentry 上报器，否则返回 no-op
 */
export function createErrorReporter(
  options: CreateErrorReporterOptions,
): ErrorReporter {
  if (options.nodeEnv !== "production" || !options.dsn) {
    return NOOP_ERROR_REPORTER;
  }
  // 环境变量校验已检查过 DSN；这里再兜底，非法值直接关闭而不是启动后反复报错
  if (!parseSentryDsn(options.dsn)) return NOOP_ERROR_REPORTER;

  const transport =
    options.transport ??
    new SentryHttpTransport(options.dsn, { logger: options.logger });

  return new SentryErrorReporter({
    environment: options.environment || options.nodeEnv,
    release: options.release || "unknown",
    transport,
    logger: options.logger,
  });
}

/**
 * @file Sentry Envelope HTTP 传输
 *
 * 不引入 Sentry SDK 依赖，直接按 Sentry/GlitchTip 兼容的 Envelope 协议
 * 把事件 POST 到 DSN 对应的 `/api/<project-id>/envelope/` 端点。
 * 上报是 best-effort：不重试、不阻塞请求、不把发送失败抛给调用方。
 */

import { Logger } from "@nestjs/common";
import { parseSentryDsn, type SentryDsn } from "@/config/sentry-dsn";
import type {
  SentryErrorEvent,
  SentryLogger,
  SentryTransport,
} from "./sentry-reporter";

/** 上报客户端标识（写入 X-Sentry-Auth 的 sentry_client 字段） */
const SENTRY_CLIENT = "uniplate-admin-api/1.0.0";

/** 默认发送超时（毫秒）：聚合平台不可达时不能长期占用事件循环 */
const DEFAULT_TIMEOUT_MS = 5000;

/** 发送失败告警最小间隔（毫秒） */
const FAILURE_LOG_INTERVAL_MS = 60_000;

/** 组装完成的 Envelope 请求 */
export interface SentryEnvelope {
  /** 上报端点 */
  url: string;
  /** HTTP 请求头 */
  headers: Record<string, string>;
  /** 完整 Envelope 请求体 */
  body: string;
}

/**
 * 将事件组装为 Sentry Envelope
 *
 * 格式：Envelope 头（JSON）\nItem 头（JSON）\n事件 JSON\n。
 * Item 头必须带 `length`（UTF-8 字节数），避免多字节字符导致解析错位。
 *
 * @param event - Sentry 事件
 * @param dsn - 已解析的 DSN
 * @returns 端点、请求头与请求体
 */
export function buildSentryEnvelope(
  event: SentryErrorEvent,
  dsn: SentryDsn,
): SentryEnvelope {
  const eventJson = JSON.stringify(event);
  const envelopeHeader = {
    event_id: event.event_id,
    dsn: dsn.dsn,
    sent_at: new Date().toISOString(),
  };
  const itemHeader = {
    type: "event",
    length: Buffer.byteLength(eventJson, "utf8"),
    content_type: "application/json",
  };

  return {
    url: dsn.envelopeUrl,
    headers: {
      "Content-Type": "application/x-sentry-envelope",
      "X-Sentry-Auth": `Sentry sentry_version=7, sentry_client=${SENTRY_CLIENT}, sentry_key=${dsn.publicKey}`,
    },
    body: `${JSON.stringify(envelopeHeader)}\n${JSON.stringify(itemHeader)}\n${eventJson}\n`,
  };
}

/** Sentry HTTP transport 配置 */
export interface SentryHttpTransportOptions {
  /** 可替换的 fetch（测试注入 mock） */
  fetch?: typeof fetch | undefined;
  /** 发送超时（毫秒） */
  timeoutMs?: number | undefined;
  /** 可注入的告警日志器 */
  logger?: SentryLogger | undefined;
}

/**
 * 通过 HTTP POST Envelope 发送 Sentry 事件
 */
export class SentryHttpTransport implements SentryTransport {
  private readonly dsn: SentryDsn;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly logger: SentryLogger;

  private lastFailureLogAt = Number.NEGATIVE_INFINITY;

  /**
   * @param dsn - Sentry/GlitchTip DSN
   * @param options - fetch、超时与日志器覆盖
   */
  constructor(dsn: string, options: SentryHttpTransportOptions = {}) {
    const parsed = parseSentryDsn(dsn);
    if (!parsed) throw new Error("无效的 SENTRY_DSN");
    this.dsn = parsed;
    this.fetchImpl = options.fetch ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.logger = options.logger ?? new Logger(SentryHttpTransport.name);
  }

  /**
   * 发送一条事件；任何网络/HTTP 错误都被吞掉并节流记录通用告警
   *
   * @param event - Sentry 事件
   */
  async send(event: SentryErrorEvent): Promise<void> {
    try {
      const envelope = buildSentryEnvelope(event, this.dsn);
      const response = await this.fetchImpl(envelope.url, {
        method: "POST",
        headers: envelope.headers,
        body: envelope.body,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) this.logFailure();
    } catch {
      this.logFailure();
    }
  }

  /** 发送失败时输出通用告警，最多每分钟一条（不输出 payload/DSN） */
  private logFailure(): void {
    const now = Date.now();
    if (now - this.lastFailureLogAt < FAILURE_LOG_INTERVAL_MS) return;
    this.lastFailureLogAt = now;
    this.logger.warn("错误上报发送失败（已忽略）");
  }
}

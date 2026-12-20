/**
 * @file Sentry/GlitchTip DSN 解析
 *
 * DSN 形如 `https://<public-key>@<host>[:port][/<path-prefix>]/<project-id>`。
 * 解析结果给出 Envelope 上报端点；DSN 中只包含可公开的事件写入 key，
 * 但日志与错误信息中仍不应输出完整 DSN，避免被滥用写入垃圾事件。
 */

/** 解析后的 DSN */
export interface SentryDsn {
  /** 原始 DSN（写入 Envelope 头） */
  dsn: string;
  /** Sentry 公共 key */
  publicKey: string;
  /** Sentry 项目 ID */
  projectId: string;
  /** Envelope 上报端点 */
  envelopeUrl: string;
}

/**
 * 解析并校验 DSN
 *
 * @param dsn - 原始 DSN 字符串
 * @returns 解析结果；非 http(s)、缺少 public key 或 project id 时返回 undefined
 */
export function parseSentryDsn(dsn: string): SentryDsn | undefined {
  if (typeof dsn !== "string" || dsn.length === 0) return undefined;

  let url: URL;
  try {
    url = new URL(dsn);
  } catch {
    return undefined;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;

  let publicKey: string;
  try {
    publicKey = decodeURIComponent(url.username);
  } catch {
    return undefined;
  }
  if (publicKey.length === 0) return undefined;

  const segments = url.pathname.split("/").filter(Boolean);
  const projectId = segments.pop();
  if (!projectId) return undefined;

  const pathPrefix = segments.length > 0 ? `/${segments.join("/")}` : "";
  return {
    dsn,
    publicKey,
    projectId,
    envelopeUrl: `${url.protocol}//${url.host}${pathPrefix}/api/${projectId}/envelope/`,
  };
}

/**
 * 判断 DSN 是否可用于环境变量校验
 *
 * @param dsn - 原始 DSN 字符串
 * @returns 是否为合法 DSN
 */
export function isValidSentryDsn(dsn: string): boolean {
  return parseSentryDsn(dsn) !== undefined;
}

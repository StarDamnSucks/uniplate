/**
 * @file 结构化日志配置
 *
 * 将 pino-http 配置抽成纯函数，便于单元测试和在不同入口复用。
 * 日志默认输出 JSON；生产环境使用 info 级别，非生产使用 debug。
 */

import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { Options } from "pino-http";
import { getTraceLogFields, resolveRequestId } from "@uniplate/server-core";

/**
 * 允许落盘的请求头白名单。
 *
 * 采用白名单而非黑名单：新增的认证头（`x-api-key`、`proxy-authorization`
 * 等）默认不会被记录，避免以后加了认证头却忘了同步 redact 列表。
 * `referer` 可能带查询串里的令牌或 PII，同样不在白名单内。
 */
const LOGGABLE_REQUEST_HEADERS = [
  "accept",
  "content-type",
  "content-length",
  "origin",
  "user-agent",
  "x-request-id",
] as const;

/**
 * 只保留白名单内的请求头。
 *
 * @param headers - 原始请求头
 * @returns 可安全落盘的请求头子集
 */
function serializeHeaders(
  headers: IncomingHttpHeaders,
): Record<string, string | string[] | undefined> {
  const serialized: Record<string, string | string[] | undefined> = {};

  for (const name of LOGGABLE_REQUEST_HEADERS) {
    const value = headers[name];

    if (value !== undefined) {
      serialized[name] = value;
    }
  }

  return serialized;
}

/**
 * 访问日志只保留 path，去掉查询串。
 *
 * 按邮箱/用户名等条件搜索时，`?email=...` 之类的 PII 会出现在 query 里，
 * 原样落盘就等于把敏感数据写进访问日志。
 *
 * @param url - 原始请求 URL
 * @returns 不含查询串的 path
 */
function stripQuery(url?: string): string {
  return (url ?? "").split("?")[0] ?? "";
}

/**
 * 自定义请求序列化器。
 *
 * 不复用 pino 默认序列化器：它会把完整 URL（含 query）以及 Express 的
 * `req.query` 对象一起写进日志。
 *
 * @param req - Express/Node 请求对象
 * @returns 可安全落盘的请求摘要
 */
function serializeRequest(req: IncomingMessage) {
  return {
    id: req.id,
    method: req.method,
    url: stripQuery(req.url),
    headers: serializeHeaders(req.headers),
    remoteAddress: req.socket?.remoteAddress,
    remotePort: req.socket?.remotePort,
  };
}

/**
 * 创建 pino-http 配置。
 *
 * @param nodeEnv - 当前运行环境
 * @returns pino-http 选项
 */
export function createPinoHttpOptions(nodeEnv: string): Options {
  return {
    level: nodeEnv === "production" ? "info" : "debug",
    // 序列化器已按白名单裁剪请求头，这里再兜底一层：即使别处直接记录
    // headers，认证类字段也不会以明文落盘。
    redact: [
      "req.headers.authorization",
      "req.headers['proxy-authorization']",
      "req.headers.cookie",
      "req.headers['x-api-key']",
      "req.headers['x-auth-token']",
      "req.headers['x-access-token']",
      "req.headers['x-refresh-token']",
      "req.headers['x-csrf-token']",
      "req.headers['x-xsrf-token']",
      "res.headers['set-cookie']",
    ],
    serializers: {
      req: serializeRequest,
    },
    // 健康检查与指标抓取频率高、无排查价值，忽略以降低日志噪声
    autoLogging: {
      ignore: (req) => {
        const path = (req.url ?? "").split("?")[0] ?? "";
        return (
          path === "/health" ||
          path.startsWith("/health/") ||
          path === "/metrics"
        );
      },
    },
    genReqId: (req, res) => {
      const requestId = resolveRequestId(req.headers["x-request-id"]);

      req.headers["x-request-id"] = requestId;
      res.setHeader("X-Request-Id", requestId);

      return requestId;
    },
    // 启用 OTel 时每条日志自动附带 trace_id/span_id（后台任务额外带 job_run_id）
    mixin: () => getTraceLogFields(),
    customProps: () => ({ service: "admin-api" }),
  };
}

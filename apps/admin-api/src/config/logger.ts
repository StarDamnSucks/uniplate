/**
 * @file 结构化日志配置
 *
 * 将 pino-http 配置抽成纯函数，便于单元测试和在不同入口复用。
 * 日志默认输出 JSON；生产环境使用 info 级别，非生产使用 debug。
 */

import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Options } from "pino-http";
import { REQUEST_ID_PATTERN } from "@uniplate/server-core";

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
  return (url ?? "").split("?")[0];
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
    headers: req.headers,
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
    redact: [
      "req.headers.authorization",
      "req.headers.cookie",
      "req.headers['x-csrf-token']",
      "res.headers['set-cookie']",
    ],
    serializers: {
      req: serializeRequest,
    },
    // 健康检查与指标抓取频率高、无排查价值，忽略以降低日志噪声
    autoLogging: {
      ignore: (req) => {
        const path = (req.url ?? "").split("?")[0];
        return path === "/health" || path === "/metrics";
      },
    },
    genReqId: (req, res) => {
      const incoming = req.headers["x-request-id"];
      const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
      const requestId =
        candidate && REQUEST_ID_PATTERN.test(candidate)
          ? candidate
          : randomUUID();

      req.headers["x-request-id"] = requestId;
      res.setHeader("X-Request-Id", requestId);

      return requestId;
    },
    customProps: () => ({ service: "admin-api" }),
  };
}

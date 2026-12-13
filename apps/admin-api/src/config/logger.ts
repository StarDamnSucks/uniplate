/**
 * @file 结构化日志配置
 *
 * 将 pino-http 配置抽成纯函数，便于单元测试和在不同入口复用。
 * 日志默认输出 JSON；生产环境使用 info 级别，非生产使用 debug。
 */

import { randomUUID } from "node:crypto";
import type { Options } from "pino-http";
import { REQUEST_ID_PATTERN } from "@uniplate/server-core";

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

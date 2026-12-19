/**
 * @file HTTP 指标中间件
 *
 * 在路由/守卫之前注册，通过响应 finish 事件记录最终状态码，
 * 因此 401/403/429 等守卫拒绝也会计入 http_requests_total。
 * 不记录 /metrics 自身，避免抓取请求污染业务指标。
 */

import { Injectable, NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { MetricsService } from "./metrics.service";

/**
 * Prometheus 标签允许的 HTTP 方法
 *
 * 客户端可以发送任意 method token，原样作为标签会让
 * `http_requests_total{method="..."}` 的基数失控。
 */
const KNOWN_HTTP_METHODS = new Set([
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
]);

/**
 * 归一化 HTTP 方法标签
 *
 * @param method - 原始请求方法
 * @returns 已知方法的大写形式，未知方法统一为 OTHER
 */
export function normalizeHttpMethod(method?: string): string {
  const normalized = (method ?? "").toUpperCase();
  return KNOWN_HTTP_METHODS.has(normalized) ? normalized : "OTHER";
}

@Injectable()
export class MetricsMiddleware implements NestMiddleware {
  constructor(private readonly metrics: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction): void {
    if (req.path === "/metrics") {
      next();
      return;
    }

    // 指标关闭时不累计任何序列，避免匿名请求通过唯一 404 路径放大基数
    if (!this.metrics.enabled) {
      next();
      return;
    }

    const start = process.hrtime.bigint();
    let observed = false;
    const observe = (status: number) => {
      // finish 与 close 可能先后触发（Node 16+ 正常结束也会发 close），只记一次
      if (observed) return;
      observed = true;
      const duration = Number(process.hrtime.bigint() - start) / 1_000_000_000;
      // 未匹配路由（404/守卫拒绝）统一归一化，绝不使用原始 req.path：
      // 匿名客户端可用 /x/<随机数> 持续制造新标签，导致 registry 无限增长。
      const matchedPath = (req.route as { path?: string } | undefined)?.path;
      const route = matchedPath
        ? `${req.baseUrl ?? ""}${matchedPath}`
        : "unmatched";
      this.metrics.observe(
        normalizeHttpMethod(req.method),
        route,
        status,
        duration,
      );
    };
    res.on("finish", () => observe(res.statusCode));
    // 客户端提前断开时不会触发 finish：按 nginx 约定记为 499，
    // 否则被中断的请求既不计入 QPS 也不计入耗时，指标会系统性偏低。
    res.on("close", () => observe(499));

    next();
  }
}

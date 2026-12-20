/**
 * @file 请求 ID 中间件
 *
 * 为每个请求生成唯一标识符，注入到请求头和响应头中，
 * 便于日志追踪和问题排查。
 *
 * - 优先使用客户端传入的 X-Request-Id
 * - 客户端未传入时自动生成 UUID
 * - 响应头中返回 X-Request-Id
 */

import { Injectable, NestMiddleware } from "@nestjs/common";
import { Request, Response, NextFunction } from "express";
import { setRequestIdOnActiveSpan } from "../../infrastructure/tracing/trace-context";
import { resolveRequestId } from "../utils/request-id";

@Injectable()
export class RequestIdMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    // 优先使用合法的客户端 Request-Id，否则自动生成 UUID
    const requestId = resolveRequestId(req.headers["x-request-id"]);

    // 注入到请求对象，供后续日志使用
    req.headers["x-request-id"] = requestId;

    // 响应头返回 Request-Id
    res.setHeader('X-Request-Id', requestId);

    // 已启用 OpenTelemetry 时把 Request-Id 写入当前 server span，便于指标/日志/链路互查
    setRequestIdOnActiveSpan(requestId);

    next();
  }
}

/**
 * @file Request-Id 解析
 *
 * 访问日志（pino genReqId）与 RequestIdMiddleware 必须使用同一套规则：
 * 合法的客户端 Request-Id 原样复用，否则生成 UUID。两处各写一份时
 * 校验口径容易漂移，出现「日志里是 A、响应头里是 B」的排查断层。
 */

import { randomUUID } from "node:crypto";
import { REQUEST_ID_PATTERN } from "../constants/request-id";

/**
 * 解析本次请求使用的 Request-Id
 *
 * @param incoming - 客户端传入的 X-Request-Id（Node 头可能是数组）
 * @returns 合法的客户端 ID，或新生成的 UUID
 */
export function resolveRequestId(incoming?: string | string[]): string {
  const candidate = Array.isArray(incoming) ? incoming[0] : incoming;
  return candidate && REQUEST_ID_PATTERN.test(candidate)
    ? candidate
    : randomUUID();
}

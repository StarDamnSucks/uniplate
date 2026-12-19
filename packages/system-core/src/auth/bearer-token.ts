/**
 * @file Bearer Token 提取
 *
 * 与 passport-jwt 的 fromAuthHeaderAsBearerToken 语义保持一致：
 * 取 Authorization 头中前两段非空白内容（scheme + token），scheme 大小写不敏感。
 * 放在业务包内，避免为了一个提取函数依赖 Express 的 Request 类型。
 */

import type { HttpHeaders } from "./http-context";

/** 与 passport-jwt 内置 auth_header 解析器相同的匹配规则 */
const AUTH_HEADER_PATTERN = /(\S+)\s+(\S+)/;

/**
 * 从请求对象提取 Bearer Token
 *
 * @param req - 含 headers 的最小请求对象
 * @returns Token 字符串；格式不合法时返回 null
 */
export function extractBearerToken(
  req: { headers: HttpHeaders },
): string | null {
  const raw = req.headers["authorization"];
  // passport-jwt 对非字符串头直接返回 null
  if (typeof raw !== "string") return null;

  const matches = raw.match(AUTH_HEADER_PATTERN);
  if (!matches || !matches[1] || matches[1].toLowerCase() !== "bearer") {
    return null;
  }
  const token = matches[2];
  if (!token) return null;
  return token;
}

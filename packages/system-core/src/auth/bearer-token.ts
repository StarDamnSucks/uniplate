/**
 * @file Bearer Token 提取
 *
 * 与 passport-jwt 的 fromAuthHeaderAsBearerToken 语义保持一致：
 * 取 Authorization 头中前两段非空白内容（scheme + token），scheme 大小写不敏感。
 * 放在业务包内，避免为了一个提取函数依赖 Express 的 Request 类型。
 */

import type { HttpHeaders } from "./http-context";

/**
 * 判断单个字符是否属于 JS 正则的 `\s` 空白集合
 *
 * 逐字符匹配不会回溯；不能对整段 Authorization 头使用 `(\S+)\s+(\S+)`
 * 这类可被多项式回溯的正则（见 {@link extractBearerToken} 的说明）。
 */
function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

/**
 * 从请求对象提取 Bearer Token
 *
 * 语义等价于 passport-jwt 的 `/(\S+)\s+(\S+)/`：跳过开头空白，取第一段
 * 非空白作 scheme（大小写不敏感），跨过一段空白后取第二段非空白作 token，
 * 其余内容忽略。这里改用线性扫描而不是正则：限流守卫会对每个带
 * Authorization 头的请求调用本函数，`(\S+)\s+(\S+)` 在超长非空白串上会
 * 呈平方级回溯（CodeQL js/polynomial-redos），可被用来阻塞事件循环。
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

  let index = 0;
  while (index < raw.length && isWhitespace(raw.charAt(index))) index += 1;

  const schemeStart = index;
  while (index < raw.length && !isWhitespace(raw.charAt(index))) index += 1;
  if (index === schemeStart) return null;
  const scheme = raw.slice(schemeStart, index);
  if (scheme.toLowerCase() !== "bearer") return null;

  const gapStart = index;
  while (index < raw.length && isWhitespace(raw.charAt(index))) index += 1;
  if (index === gapStart) return null;

  const tokenStart = index;
  while (index < raw.length && !isWhitespace(raw.charAt(index))) index += 1;
  if (index === tokenStart) return null;

  return raw.slice(tokenStart, index);
}

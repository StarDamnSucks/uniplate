/**
 * @file 测试日志脱敏工具
 *
 * Playwright 的调试日志会记录请求/响应体，登录接口会包含密码和 accessToken。
 * 所有写入报告或文件的文本都必须先经过这里。
 */

const SENSITIVE_KEY =
  /(password|passwd|pwd|token|authorization|csrf|secret|cookie)/i;

/** 递归脱敏对象中的敏感字段 */
export function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactValue(item),
      ]),
    );
  }
  return value;
}

/** 脱敏 JSON 或表单文本 */
export function redactText(text: string): string {
  const trimmed = text.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.stringify(redactValue(JSON.parse(trimmed)), null, 2);
    } catch {
      // 非合法 JSON，继续走文本兜底
    }
  }

  return text
    .replace(
      /("?(?:password|passwd|pwd|accessToken|refreshToken|token|authorization|csrfToken|secret)"?\s*[:=]\s*)"?[^",&\s}]+"?/gi,
      '$1"[REDACTED]"',
    )
    .replace(
      /(password|passwd|pwd|accessToken|refreshToken|token|csrfToken)=([^&\s]+)/gi,
      "$1=[REDACTED]",
    )
    .replace(
      /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      "[REDACTED_JWT]",
    );
}

/** Cookie 只保留名称，不保留值 */
export function redactCookies(
  cookies: Array<{ name: string; domain: string; path: string }>,
): string {
  return cookies
    .map((cookie) => `${cookie.name} (${cookie.domain}${cookie.path})`)
    .join("; ");
}

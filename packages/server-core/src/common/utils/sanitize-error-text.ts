/**
 * @file 错误文本脱敏工具
 *
 * 操作日志的 `error_stack` 落库前只保留 `name: message`（不写堆栈），
 * 但 Prisma/PostgreSQL 的 message 仍会带出表名、列名、约束名、源码路径
 * 或敏感键值，因此写入前就调用本函数脱敏；归档表、死信表与直读数据库
 * 的角色只能看到脱敏后的文本。详情接口读取历史数据时再兜底脱敏一次。
 *
 * 与 {@link maskSensitiveFields} 的区别：后者按字段名处理结构化对象，
 * 这里处理的是自由文本。
 */

import { buildSensitiveKeyValuePattern } from "../constants/sensitive-keys";

/** 默认截断长度（字符） */
const DEFAULT_MAX_LENGTH = 300;

/** 堆栈单行截断长度（字符），避免恶意构造的超长行放大事件体积 */
const STACK_LINE_MAX_LENGTH = 1000;

/** 上报堆栈的默认总长度上限（字符） */
const DEFAULT_STACK_MAX_LENGTH = 8000;

/** 上报路由模板的默认长度上限（字符） */
const DEFAULT_ROUTE_MAX_LENGTH = 200;

/** 移除控制字符，避免把终端转义/换行注入路由 tag */
function stripControlChars(value: string): string {
  let result = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) result += char;
  }
  return result;
}

/** 绝对路径片段（POSIX），如 /Users/app/src/user.service.ts */
const POSIX_PATH_PATTERN = /(?:\/[\w.@+-]+){2,}\/?/g;

/** 反引号包裹的标识符（表名/列名/约束名） */
const BACKTICK_IDENTIFIER_PATTERN = /`[^`]*`/g;

/**
 * 对错误文本做脱敏与截断
 *
 * 处理顺序：压缩空白 → 打码敏感键值 → 替换绝对路径 → 替换反引号标识符 → 截断。
 *
 * @param text - 原始错误文本（可为 null/undefined/非字符串）
 * @param maxLength - 最大返回长度，默认 300 字符
 * @returns 脱敏后的单行文本；入参非字符串时返回空字符串
 *
 * @example
 * ```typescript
 * sanitizeErrorText(
 *   "Invalid `prisma.sysUser.create()` invocation in /app/src/user.ts:12\n" +
 *     "Unique constraint failed on the fields: (`username`)",
 * );
 * // "Invalid <identifier> invocation in <path> Unique constraint failed on the fields: (<identifier>)"
 * ```
 */
export function sanitizeErrorText(
  text: unknown,
  maxLength = DEFAULT_MAX_LENGTH,
): string {
  if (typeof text !== "string" || text.length === 0) return "";

  let result = text.replace(/\s+/g, " ").trim();
  // 与 maskSensitiveFields 共用同一份敏感键清单
  result = result.replace(buildSensitiveKeyValuePattern(), "$1=***");
  result = result.replace(POSIX_PATH_PATTERN, "<path>");
  result = result.replace(BACKTICK_IDENTIFIER_PATTERN, "<identifier>");

  if (result.length > maxLength) {
    result = `${result.slice(0, maxLength)}…`;
  }
  return result;
}

/**
 * 对错误堆栈逐行脱敏并保留换行结构
 *
 * 现有 `sanitizeErrorText` 会把换行压缩为空格，适合日志摘要但会破坏 Sentry
 * 依赖的堆栈帧结构。这里对每一行复用同一脱敏规则，再拼接为多行文本，并对
 * 单行 / 总长度分别截断，避免超大堆栈放大上报体积。
 *
 * @param stack - 原始 `Error.stack`
 * @param maxLength - 总长度上限，默认 8000 字符
 * @returns 脱敏后的多行堆栈；入参非字符串或为空时返回空字符串
 */
export function sanitizeStackTrace(
  stack: unknown,
  maxLength = DEFAULT_STACK_MAX_LENGTH,
): string {
  if (typeof stack !== "string" || stack.length === 0) return "";

  const sanitized = stack
    .split(/\r?\n/)
    .map((line) => sanitizeErrorText(line, STACK_LINE_MAX_LENGTH))
    .filter((line) => line.length > 0)
    .join("\n");

  if (sanitized.length > maxLength) {
    return `${sanitized.slice(0, maxLength)}…`;
  }
  return sanitized;
}

/**
 * 脱敏上报用的路由路径
 *
 * 只保留 pathname：去掉查询串与片段（可能带 token/PII），清除控制字符，
 * 对路径中的敏感键值按统一清单打码，并截断超长路径。与 `sanitizeErrorText`
 * 不同，这里不替换 `/` 路径本身，否则路由模板会失去排查价值。
 *
 * @param rawPath - 原始路由/路径（可包含查询串）
 * @param maxLength - 最大长度，默认 200 字符
 * @returns 脱敏后的路径；非字符串、空路径或只有查询串时返回 undefined
 */
export function sanitizeRoutePath(
  rawPath: unknown,
  maxLength = DEFAULT_ROUTE_MAX_LENGTH,
): string | undefined {
  if (typeof rawPath !== "string" || rawPath.length === 0) return undefined;

  const pathOnly = rawPath.split(/[?#]/, 1)[0] ?? "";
  if (pathOnly.length === 0) return undefined;

  const sanitized = stripControlChars(
    pathOnly.replace(buildSensitiveKeyValuePattern(), "$1=***"),
  ).slice(0, maxLength);

  return sanitized.length > 0 ? sanitized : undefined;
}

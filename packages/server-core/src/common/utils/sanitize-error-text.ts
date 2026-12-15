/**
 * @file 错误文本脱敏工具
 *
 * 操作日志的 `error_stack` 落库时已只保留 `name: message`（不写堆栈），
 * 但 Prisma/PostgreSQL 的 message 仍会带出表名、列名、约束名和源码路径。
 * 详情接口对具备 `monitor:operlog:list` 的用户开放，因此读取时再做一次
 * 关键字脱敏，避免把数据库结构信息当成调试信息外泄。
 *
 * 与 {@link maskSensitiveFields} 的区别：后者按字段名处理结构化对象，
 * 这里处理的是自由文本。
 */

import { buildSensitiveKeyValuePattern } from "../constants/sensitive-keys";

/** 默认截断长度（字符） */
const DEFAULT_MAX_LENGTH = 300;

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

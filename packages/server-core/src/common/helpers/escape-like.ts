/**
 * @file SQL LIKE 通配符转义工具
 *
 * Prisma 的 `contains` 查询底层使用 SQL LIKE 操作符，
 * 用户输入的 `%` 和 `_` 会被解释为通配符，可能导致意外结果。
 * 本工具函数转义这些特殊字符，确保精确匹配。
 */

/**
 * 转义 LIKE 通配符
 *
 * 将 `%` 转义为 `\%`，`_` 转义为 `\_`
 *
 * @param str - 用户输入的搜索字符串
 * @returns 转义后的字符串
 */
export function escapeLike(str: string): string {
  // H12: 先转义反斜杠，再转义 % 和 _，避免转义序列交互
  return str.replace(/[\\%_]/g, "\\$&");
}

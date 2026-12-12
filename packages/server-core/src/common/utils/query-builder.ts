/**
 * @file 模糊查询基础工具
 *
 * 提供 `buildLikeFilter` 通用函数，消除各 Service 中重复的
 * `escapeLike` + `mode: "insensitive"` 模式。
 *
 * 各模块的专用筛选构建函数已迁移到对应 `dto/` 目录中：
 * - user/dto/user-filter.ts
 * - role/dto/role-filter.ts
 * - log/dto/log-filter.ts
 *
 * @example
 * ```typescript
 * import { buildLikeFilter } from "@uniplate/server-core";
 * Object.assign(where, buildLikeFilter("username", query.username));
 * ```
 */

import { escapeLike } from "../helpers/escape-like";

/** Prisma 字符串筛选条件 */
export interface StringFilter {
  contains: string;
  mode: "insensitive";
}

/**
 * 构建模糊查询条件（大小写不敏感）
 *
 * 当搜索值为空或未定义时返回 undefined，便于 Object.assign 跳过低值。
 *
 * @param field - 数据库字段名（Prisma 模型字段名）
 * @param value - 搜索值，为空时跳过
 * @returns 筛选条件对象，或 undefined
 *
 * @example
 * ```typescript
 * buildLikeFilter("username", "admin")
 * // { username: { contains: "admin", mode: "insensitive" } }
 *
 * buildLikeFilter("username", undefined)
 * // undefined
 * ```
 */
export function buildLikeFilter(
  field: string,
  value?: string | null,
): Record<string, StringFilter> | undefined {
  if (!value) return undefined;
  return { [field]: { contains: escapeLike(value), mode: "insensitive" } };
}

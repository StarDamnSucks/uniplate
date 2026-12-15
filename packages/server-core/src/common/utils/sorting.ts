/**
 * @file 白名单排序工具
 *
 * 列表接口只允许按接口显式声明的字段排序：白名单负责把「接口字段名」
 * 映射为 Prisma 字段名，白名单外的字段一律 400，避免任意字段排序
 * 变成对未索引列的全表排序，也避免把内部字段名暴露成 API 契约。
 *
 * @example
 * ```typescript
 * const orderBy = buildOrderBy(
 *   query,
 *   { username: "username", createTime: "createTime" },
 *   [{ createTime: "desc" }, { userId: "desc" }],
 *   "userId",
 * );
 * ```
 */

import { BadRequestException } from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";

/** 排序查询参数（与 PaginationDto 的 sortField/sortOrder 对应） */
export interface SortQuery {
  /** 排序字段（接口字段名） */
  sortField?: string;
  /** 排序方向 */
  sortOrder?: string;
}

/** 排序字段白名单：接口字段名 -> Prisma 字段名 */
export type SortWhitelist = Readonly<Record<string, string>>;

/** 排序方向 */
export type SortDirection = "asc" | "desc";

/**
 * 解析排序方向
 *
 * DTO 已用 @IsIn 限制为 asc/desc；这里对非 HTTP 入口（内部调用、脚本）
 * 继续兜底，只有显式 desc 才降序。
 *
 * @param sortOrder - 原始排序方向
 * @returns 规范化的排序方向
 */
export function resolveSortDirection(sortOrder?: string): SortDirection {
  return sortOrder === "desc" ? "desc" : "asc";
}

/**
 * 按白名单构建 Prisma orderBy
 *
 * - 未传 sortField：返回调用方默认排序（保持各接口原有行为）；
 * - 白名单命中：返回 `[{ 字段: 方向 }, ...]`，可追加稳定排序键；
 * - 白名单未命中：抛 400，错误码来自共享 ERROR_CODES。
 *
 * 使用 `Object.hasOwn` 而不是直接取值，避免 `constructor`、`__proto__`
 * 这类原型链键被误判为合法字段。
 *
 * @param query - 排序查询参数
 * @param whitelist - 接口字段名到 Prisma 字段名的白名单
 * @param defaultOrderBy - 未指定排序时的默认排序
 * @param tiebreaker - 稳定排序键（分页场景避免同值行跨页漂移）
 * @returns Prisma orderBy 条件
 * @throws BadRequestException 排序字段不在白名单内
 */
export function buildOrderBy(
  query: SortQuery | undefined,
  whitelist: SortWhitelist,
  defaultOrderBy: unknown,
  tiebreaker?: string,
): unknown {
  const sortField = query?.sortField;
  if (!sortField) return defaultOrderBy;

  const prismaField = Object.hasOwn(whitelist, sortField)
    ? whitelist[sortField]
    : undefined;
  if (!prismaField) {
    throw new BadRequestException({
      code: ERROR_CODES.BAD_REQUEST,
      message: `不支持的排序字段：${sortField}`,
    });
  }

  const direction = resolveSortDirection(query?.sortOrder);
  const orderBy: Array<Record<string, SortDirection>> = [
    { [prismaField]: direction },
  ];
  if (tiebreaker && tiebreaker !== prismaField) {
    orderBy.push({ [tiebreaker]: direction });
  }
  return orderBy;
}

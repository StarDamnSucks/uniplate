/**
 * @file 功能开关筛选与排序白名单
 */

import { buildLikeFilter } from "@uniplate/server-core";

/** 功能开关列表可排序字段白名单（key 为接口字段名，value 为 Prisma 字段名） */
export const FEATURE_FLAG_SORT_WHITELIST = {
  flagKey: "flagKey",
  createTime: "createTime",
  updateTime: "updateTime",
} as const;

/**
 * 构建功能开关列表筛选条件
 *
 * @param query - 查询条件（flagKey 模糊匹配）
 * @returns Prisma where 子句
 */
export function buildFeatureFlagFilters(query: { flagKey?: string }) {
  return {
    ...buildLikeFilter("flagKey", query.flagKey),
  };
}

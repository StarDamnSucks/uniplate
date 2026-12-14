/**
 * @file 角色管理筛选条件构建器
 *
 * 从 common/utils/query-builder.ts 提取，归属到角色模块，
 * 遵循"过滤逻辑靠近使用方"原则。
 */

import { buildLikeFilter } from "@uniplate/server-core";

/**
 * 角色列表可排序字段白名单
 *
 * key 是接口字段名，value 是 Prisma 字段名；白名单外字段由 buildOrderBy 返回 400。
 * 不开放生成列 roleKeySearch：它是搜索用的内部列，不是 API 契约。
 */
export const ROLE_SORT_WHITELIST = {
  roleName: "roleName",
  roleKey: "roleKey",
  roleSort: "roleSort",
  status: "status",
  createTime: "createTime",
} as const;

/**
 * 构建角色管理模块的筛选条件
 *
 * @param query - 包含 roleName/status/roleKey 等筛选字段的查询对象
 * @returns Prisma SysRole where 子句
 */
export function buildRoleFilters(query: {
  roleName?: string;
  status?: number | string;
  roleKey?: string;
}) {
  return {
    ...buildLikeFilter("roleName", query.roleName),
    ...(query.status !== undefined ? { status: Number(query.status) } : {}),
    // roleKey 是 citext：ILIKE 走不到 ((role_key)::text) 的 trgm 索引，
    // 改查生成列 role_key_search（text），见 20261112090000 迁移
    ...buildLikeFilter("roleKeySearch", query.roleKey),
  };
}

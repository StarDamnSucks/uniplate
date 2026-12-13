/**
 * @file 日志管理筛选条件构建器
 *
 * 从 common/utils/query-builder.ts 提取，归属到日志模块，
 * 遵循"过滤逻辑靠近使用方"原则。
 */

import { buildLikeFilter } from "@uniplate/server-core";

/**
 * 构建操作日志模块的筛选条件
 *
 * @param query - 包含 title/operName/status/businessType 的查询对象
 * @returns Prisma SysOperationLog where 子句
 *
 * 注意：前端使用 title 参数，对应数据库的 requestModule 字段
 */
export function buildOperationLogFilters(query: {
  title?: string;
  operName?: string;
  username?: string;
  status?: number | string;
  businessType?: number | string;
}) {
  // operName 与 username 都对应数据库 username：同时传入时以 operName 为准，
  // 避免两个 spread 后者覆盖前者导致筛选条件静默失效。
  const username = query.operName ?? query.username;
  return {
    ...buildLikeFilter("requestModule", query.title), // 前端 title 对应数据库 requestModule
    ...buildLikeFilter("username", username),
    ...(query.status !== undefined ? { status: Number(query.status) } : {}),
    ...(query.businessType !== undefined
      ? { businessType: Number(query.businessType) }
      : {}),
  };
}

/**
 * 构建登录日志模块的筛选条件
 *
 * @param query - 包含 username/ipaddr/status 的查询对象
 * @returns Prisma SysLoginInfo where 子句
 *
 * 注意：前端使用 ipaddr 参数，对应数据库的 ipAddress 字段
 */
export function buildLoginLogFilters(query: {
  username?: string;
  ipaddr?: string;
  status?: number | string;
}) {
  return {
    ...buildLikeFilter("username", query.username),
    ...buildLikeFilter("ipAddress", query.ipaddr), // 前端 ipaddr 对应数据库 ipAddress
    ...(query.status !== undefined ? { status: Number(query.status) } : {}),
  };
}

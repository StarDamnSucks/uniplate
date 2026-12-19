/**
 * @file 用户管理筛选条件构建器
 *
 * 从 common/utils/query-builder.ts 提取，归属到用户模块，
 * 遵循"过滤逻辑靠近使用方"原则。
 */

import { buildLikeFilter, escapeLike } from "@uniplate/server-core";

/**
 * 用户列表可排序字段白名单
 *
 * key 是接口字段名，value 是 Prisma 字段名；白名单外字段由 buildOrderBy 返回 400。
 * 只收录标量列：关联字段（如 deptName）排序需要额外的 join 语义，暂不开放。
 */
export const USER_SORT_WHITELIST = {
  username: "username",
  nickname: "nickname",
  email: "email",
  phoneNumber: "phoneNumber",
  status: "status",
  createTime: "createTime",
  loginDate: "loginDate",
} as const;

/**
 * 构建用户管理模块的筛选条件
 *
 * @param query - 包含 keyword/username/status/email 等筛选字段的查询对象
 * @returns Prisma SysUser where 子句
 */
export function buildUserFilters(query: {
  username?: string | undefined;
  keyword?: string | undefined;
  status?: number | string | undefined;
  email?: string | undefined;
  deptId?: number | string | undefined;
}) {
  const keyword = query.keyword?.trim();
  return {
    // username 是 citext：ILIKE 走不到 ((username)::text) 的 trgm 索引，
    // 改查生成列 username_search（text），见 20261112090000 迁移
    ...buildLikeFilter("usernameSearch", query.username),
    ...(query.status !== undefined ? { status: Number(query.status) } : {}),
    ...buildLikeFilter("email", query.email),
    // deptId=0 表示「未分配部门」：sys_user.dept_id 为 NULL，
    // 按字面 0 匹配永远查不到，必须转换成 IS NULL。
    ...(query.deptId !== undefined
      ? { deptId: BigInt(query.deptId) === BigInt(0) ? null : BigInt(query.deptId) }
      : {}),
    ...(keyword
      ? {
          OR: [
            { usernameSearch: { contains: escapeLike(keyword), mode: "insensitive" as const } },
            { nickname: { contains: escapeLike(keyword), mode: "insensitive" as const } },
          ],
        }
      : {}),
  };
}

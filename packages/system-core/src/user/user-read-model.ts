/**
 * @file 用户读模型
 *
 * 用户查询的 SELECT 投影、响应映射与编译期 DTO 对齐断言集中在这里，
 * 查询服务与授权服务共用同一份列集合，避免各自拼 select 导致漂移。
 */

import { Prisma } from "@prisma/client";
import type { DtoConforms, Expect } from "@uniplate/server-core";
import type {
  UserDetailResponseDto,
  UserListItemResponseDto,
  UserRoleBriefResponseDto,
} from "./dto/user-response.dto";

/** 用户查询返回字段（排除密码等敏感信息） */
export const USER_SELECT = {
  userId: true,
  username: true,
  nickname: true,
  email: true,
  phoneNumber: true,
  avatar: true,
  status: true,
  isAdmin: true,
  deptId: true,
  dept: { select: { deptName: true } },
  loginIp: true,
  loginDate: true,
  createTime: true,
  updateTime: true,
} satisfies Prisma.SysUserSelect;

/** USER_SELECT 的查询结果（主键为 bigint、时间为 Date，序列化后才是字符串） */
export type UserSelectRow = Prisma.SysUserGetPayload<{
  select: typeof USER_SELECT;
}>;

/** 编译期断言：USER_SELECT 序列化后的字段与类型必须与 UserDetailResponseDto 一致 */
type _UserSelectMatchesDto = Expect<
  DtoConforms<UserSelectRow, UserDetailResponseDto>
>;

/** 列表项的运行时形态：USER_SELECT 全部列（dept 扁平化）加角色信息 */
export type UserListItemRow = Omit<UserSelectRow, "dept"> & {
  deptName: string | null;
  roleIds: string[];
  roles: UserRoleBriefResponseDto[];
};

/** 编译期断言：列表项字段与 DTO 完全一致（列表不返回 dept） */
type _UserListMatchesDto = Expect<
  DtoConforms<UserListItemRow, UserListItemResponseDto>
>;

/**
 * 列表项映射：扁平化部门字段并附加角色信息
 *
 * 主键与时间保持 Prisma 原始值，由全局响应拦截器和 JSON 序列化转成字符串。
 *
 * @param user - USER_SELECT 查询结果
 * @param roles - 该用户的角色简要信息
 * @returns 列表项响应
 */
export function toUserListItem(
  user: UserSelectRow,
  roles: UserRoleBriefResponseDto[],
): UserListItemRow {
  const { dept, ...base } = user;
  return {
    ...base,
    deptName: dept?.deptName ?? null,
    roleIds: roles.map((role) => role.roleId),
    roles,
  };
}

/**
 * 权限/存在性判断所需的最小用户字段
 *
 * 与 {@link USER_SELECT} 分开：这里只回答「是谁、能不能操作」，
 * 不读取密码哈希、refresh token 哈希、登录 IP 等敏感列。
 */
export const USER_ACCESS_SELECT = {
  userId: true,
  username: true,
  isAdmin: true,
  status: true,
  deptId: true,
} as const;

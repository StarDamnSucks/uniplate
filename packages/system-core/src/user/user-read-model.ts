/**
 * @file 用户读模型
 *
 * 用户查询的 SELECT 投影、响应映射与编译期 DTO 对齐断言集中在这里，
 * 查询服务与授权服务共用同一份列集合，避免各自拼 select 导致漂移。
 */

import { Prisma } from "@prisma/client";
import { maskPii } from "@uniplate/server-core";
import type {
  DtoConforms,
  Expect,
  PiiKind,
} from "@uniplate/server-core";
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

/**
 * 用户响应中需要掩码的 PII 字段
 *
 * 列表、创建/更新响应一律下发掩码值；完整值只能通过带审计的
 * `GET /sys-users/:id/sensitive` 获取。
 */
export const USER_PII_FIELDS = {
  email: "email",
  phoneNumber: "phone",
  loginIp: "ip",
} as const satisfies Record<string, PiiKind>;

/** 用户可显式查看的敏感字段名 */
export const USER_SENSITIVE_FIELDS = Object.keys(
  USER_PII_FIELDS,
) as (keyof typeof USER_PII_FIELDS)[];

/**
 * 掩码用户行中的 PII
 *
 * @param row - USER_SELECT 查询结果
 * @returns 掩码后的同一行（结构不变）
 */
export function maskUserPii(row: UserSelectRow): UserSelectRow {
  return {
    ...row,
    email: maskPii(row.email, USER_PII_FIELDS.email) ?? null,
    phoneNumber: maskPii(row.phoneNumber, USER_PII_FIELDS.phoneNumber) ?? null,
    loginIp: maskPii(row.loginIp, USER_PII_FIELDS.loginIp) ?? null,
  };
}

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
  const { dept, ...base } = maskUserPii(user);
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

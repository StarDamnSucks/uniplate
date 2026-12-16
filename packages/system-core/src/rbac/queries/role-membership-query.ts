/**
 * @file 用户-角色关联查询（唯一实现）
 *
 * 同一张 `sys_user_role` 在不同场景需要三种口径，此前散落在用户、角色、
 * 认证、菜单、数据权限与缓存失效等处，调用方各自拼 where 条件：
 * - all：不看角色状态，用于「操作者自己拥有哪些角色」的层级比较
 * - active：启用且未删除，参与鉴权、数据权限与菜单过滤
 * - notDeleted：未删除（含停用），用于编辑回显
 *
 * 口径必须显式传参，禁止调用方再自行拼角色过滤条件。
 */

import type { Prisma } from "@prisma/client";
import type { PrismaService } from "@uniplate/server-core";
import {
  ACTIVE_ROLE_FILTER,
  NOT_DELETED_ROLE_FILTER,
} from "../relation-filters";

/** 只依赖用户-角色关联表的最小查询能力 */
export type RoleMembershipClient = Pick<PrismaService, "sysUserRole">;

/**
 * 用户-角色关联的读取口径
 *
 * - all：全部关联。仅用于操作者自身角色集合的层级比较，参与比较的是
 *   角色 ID，不读取角色状态。
 * - active：启用且未软删。鉴权、数据权限、菜单过滤使用。
 * - notDeleted：未软删（含停用）。编辑回显使用，避免保存时静默丢失关联。
 */
export const ROLE_MEMBERSHIP_SCOPES = {
  all: {},
  active: ACTIVE_ROLE_FILTER,
  notDeleted: NOT_DELETED_ROLE_FILTER,
} satisfies Record<string, Prisma.SysRoleWhereInput>;

/** 读取口径名称 */
export type RoleMembershipScope = keyof typeof ROLE_MEMBERSHIP_SCOPES;

/**
 * 角色口径转成查询条件
 *
 * all 口径不生成 `role` 条件，保持与历史查询完全一致的 where 形态。
 */
function roleWhere(
  scope: RoleMembershipScope,
): { role?: Prisma.SysRoleWhereInput } {
  return scope === "all" ? {} : { role: ROLE_MEMBERSHIP_SCOPES[scope] };
}

/** 将角色 ID 统一转成字符串集合，供层级比较使用 */
export function toRoleIdSet(
  roleIds: Iterable<bigint | string | number>,
): Set<string> {
  return new Set(Array.from(roleIds, (roleId) => String(roleId)));
}

/**
 * 查询单个用户的角色 ID
 *
 * @param client - Prisma 服务或事务客户端
 * @param userId - 用户 ID
 * @param scope - 角色口径，默认 all
 * @returns 角色 ID 数组（保持 BigInt 数据库类型）
 */
export async function findUserRoleIds(
  client: RoleMembershipClient,
  userId: bigint,
  scope: RoleMembershipScope = "all",
): Promise<bigint[]> {
  const rows = await client.sysUserRole.findMany({
    where: { userId, ...roleWhere(scope) },
    select: { roleId: true },
  });
  return rows.map((row) => row.roleId);
}

/**
 * 查询单个用户的角色 ID 集合（字符串）
 *
 * 层级比较与权限子集判断都用字符串形式，集中在这里转换，
 * 避免各调用方分别 `String()` 造成精度或类型口径漂移。
 */
export async function findUserRoleIdSet(
  client: RoleMembershipClient,
  userId: bigint,
  scope: RoleMembershipScope = "all",
): Promise<Set<string>> {
  return toRoleIdSet(await findUserRoleIds(client, userId, scope));
}

/**
 * 查询角色下的成员用户 ID
 *
 * @param client - Prisma 服务或事务客户端
 * @param roleId - 角色 ID
 * @returns 成员用户 ID 数组
 */
export async function findRoleMemberIds(
  client: RoleMembershipClient,
  roleId: bigint,
): Promise<bigint[]> {
  const rows = await client.sysUserRole.findMany({
    where: { roleId },
    select: { userId: true },
  });
  return rows.map((row) => row.userId);
}

/**
 * 批量查询多个用户的角色关联
 *
 * 一次查询覆盖批量接口的全部目标，避免逐个用户查库。
 *
 * @param client - Prisma 服务或事务客户端
 * @param userIds - 目标用户 ID 列表
 * @param scope - 角色口径，默认 all
 * @returns 用户-角色关联行
 */
export async function findUserRoleLinks(
  client: RoleMembershipClient,
  userIds: bigint[],
  scope: RoleMembershipScope = "all",
): Promise<Array<{ userId: bigint; roleId: bigint }>> {
  if (userIds.length === 0) return [];
  return client.sysUserRole.findMany({
    where: { userId: { in: userIds }, ...roleWhere(scope) },
    select: { userId: true, roleId: true },
  });
}

/**
 * 判断用户是否直接关联了指定角色
 *
 * 复用 {@link findUserRoleIds}，与层级比较使用同一份关联读取。
 */
export async function userHasRole(
  client: RoleMembershipClient,
  userId: bigint,
  roleId: bigint,
): Promise<boolean> {
  return (await findUserRoleIds(client, userId)).includes(roleId);
}

/**
 * 目标角色中是否存在操作者未持有的角色
 *
 * 角色层级校验的唯一判定。两份实现（角色域与用户域）此前各自展开
 * 集合比较；错误码仍由调用域决定（ROLE_FORBIDDEN / USER_FORBIDDEN），
 * 它们是各自接口契约的一部分，这里统一的是「谁高于谁」的判定本身。
 *
 * @param operatorRoleIds - 操作者拥有的角色 ID
 * @param targetRoleIds - 目标（用户/角色成员）的角色 ID
 * @returns 目标持有操作者没有的角色时为 true
 */
export function hasHigherRole(
  operatorRoleIds: Iterable<string>,
  targetRoleIds: Iterable<string>,
): boolean {
  const operator =
    operatorRoleIds instanceof Set
      ? operatorRoleIds
      : new Set(operatorRoleIds);
  for (const roleId of targetRoleIds) {
    if (!operator.has(roleId)) return true;
  }
  return false;
}

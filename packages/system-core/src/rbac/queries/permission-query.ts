/**
 * @file 用户权限查询（唯一实现）
 *
 * 权限来源固定为「用户 → 启用角色 → 角色菜单 → 启用菜单」。
 * 权限守卫（鉴权）与角色服务（授权）必须共用本文件：此前存在三份
 * 近似的原生 SQL，其中 `!= ''` 与 `<> ''` 已经漂移，任一处改动都会
 * 让守卫与授权校验的判定不一致。
 */

import type { PrismaService } from "@uniplate/server-core";

/** 只依赖原始查询能力，便于在事务客户端与测试替身中复用 */
export type PermissionQueryClient = Pick<PrismaService, "$queryRaw">;

/**
 * 查询用户拥有的全部权限标识
 *
 * 过滤口径（唯一来源，调用方不得再自行拼 SQL）：
 * - 角色启用且未软删
 * - 菜单启用且未软删
 * - 权限标识非 NULL 且非空串
 *
 * @param client - Prisma 服务或事务客户端
 * @param userId - 用户 ID（BigInt，避免字符串拼接）
 * @returns 去重后的权限标识集合
 */
export async function findUserPermissions(
  client: PermissionQueryClient,
  userId: bigint,
): Promise<Set<string>> {
  // 联合表没有 Prisma 关系，只能走原生 SQL；软删除扩展不覆盖这里，
  // 因此必须显式过滤 status/deleted_at。
  const rows = await client.$queryRaw<Array<{ permission: string }>>`
    SELECT DISTINCT m.permission
    FROM sys_user_role ur
    INNER JOIN sys_role r ON ur.role_id = r.role_id
    INNER JOIN sys_role_menu rm ON ur.role_id = rm.role_id
    INNER JOIN sys_menu m ON rm.menu_id = m.menu_id
    WHERE ur.user_id = ${userId}
      AND r.status = 1
      AND r.deleted_at IS NULL
      AND m.status = 1
      AND m.deleted_at IS NULL
      AND m.permission IS NOT NULL
      AND m.permission <> ''
  `;
  return new Set(rows.map((row) => row.permission));
}

/**
 * 判断用户是否拥有指定权限
 *
 * 复用 {@link findUserPermissions}，保证「单权限判断」与「权限集合」
 * 永远同口径，不会出现只在其中一处补过滤条件的情况。
 *
 * @param client - Prisma 服务或事务客户端
 * @param userId - 用户 ID
 * @param permission - 权限标识（如 system:role:grant）
 * @returns 是否拥有该权限
 */
export async function userHasPermission(
  client: PermissionQueryClient,
  userId: bigint,
  permission: string,
): Promise<boolean> {
  const permissions = await findUserPermissions(client, userId);
  return permissions.has(permission);
}

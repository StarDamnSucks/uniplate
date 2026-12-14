/**
 * @file 用户管理验证工具函数
 *
 * 提供用户管理相关的通用验证逻辑，消除 Service 中的重复代码。
 * 通过纯函数+依赖参数模式，不改变现有 DI 结构。
 */

import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ERROR_CODES } from "@uniplate/contracts";

/**
 * 校验角色 ID 是否可以分配给用户（事务内调用）
 *
 * 规则：「停用角色只能保留已有关系，不能新增」。
 *
 * - 角色必须存在（软删除由扩展过滤，视同不存在）；
 * - 启用角色可直接分配；
 * - 停用角色只有在用户**当前已关联**时才允许继续保留。
 *
 * 不能简单地一律要求 `status=1`：用户详情会回显含停用的角色
 * （见 `getUserRoleIdsMap`，否则编辑保存会静默丢掉原有停用关联），
 * 一律拒绝会让这类用户的任何编辑都 400；只拦「新增」既关闭了
 * API 层绕过 UI 分配停用角色的口子，也不影响既有数据。
 *
 * @param tx - Prisma 事务客户端
 * @param roleIds - 角色 ID 字符串数组（已去重规范化）
 * @param userId - 目标用户 ID；创建用户时传 `null`（没有任何已有关系）
 * @throws BadRequestException 角色不存在，或新增了已停用角色
 */
export async function validateRoleIds(
  tx: Prisma.TransactionClient,
  roleIds: string[],
  userId: bigint | null = null,
): Promise<void> {
  if (!roleIds.length) return;

  const targetIds = roleIds.map((id) => BigInt(id));
  // 软删除扩展会自动过滤已删除角色：查不到即视为不存在
  const roles = await tx.sysRole.findMany({
    where: { roleId: { in: targetIds } },
    select: { roleId: true, status: true },
  });
  const roleById = new Map(
    roles.map((role) => [String(role.roleId), role.status]),
  );

  const needsExistingLink = roleIds.some((id) => {
    const status = roleById.get(String(BigInt(id)));
    return status !== undefined && status !== 1;
  });

  // 快速路径：全部启用且都存在，无需再查已有关系
  if (!needsExistingLink) {
    if (roleById.size !== roleIds.length) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "部分角色不存在或已停用" });
    }
    return;
  }

  const existing = userId
    ? await tx.sysUserRole.findMany({
        where: { userId, roleId: { in: targetIds } },
        select: { roleId: true },
      })
    : [];
  const existingIds = new Set(existing.map((item) => String(item.roleId)));

  const illegal = roleIds.filter((id) => {
    const key = String(BigInt(id));
    const status = roleById.get(key);
    if (status === undefined) return true; // 不存在（含软删除）
    if (status === 1) return false; // 启用角色，可自由分配
    return !existingIds.has(key); // 停用角色：仅允许保留已有关系
  });

  if (illegal.length > 0) {
    throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "部分角色不存在或已停用" });
  }
}

/**
 * 构建用户角色关联创建数据
 *
 * @param userId - 用户 ID（BigInt）
 * @param roleIds - 角色 ID 数组
 * @returns Prisma 批量创建数据
 */
export function buildUserRoleCreateData(
  userId: bigint,
  roleIds: (string | number)[],
): Prisma.SysUserRoleCreateManyInput[] {
  return roleIds.map((roleId) => ({
    userId,
    roleId: BigInt(roleId),
  }));
}

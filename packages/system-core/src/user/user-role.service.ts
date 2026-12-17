/**
 * @file 用户角色关联服务
 *
 * 负责用户-角色关联的批量操作，从 SysUserService 中提取，
 * 降低 SysUserService 的文件规模（288 → ~250行），
 * 使用户角色分配逻辑可独立测试和复用。
 *
 * 职责：
 * - 为用户全量替换角色（先校验新角色 → 删旧关联 → 创建新关联）
 *
 * 使用方式：
 * ```typescript
 * // 在事务内调用
 * await this.userRoleService.assignRoles(tx, userId, roleIds);
 * ```
 */

import { BadRequestException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ERROR_CODES } from "@uniplate/contracts";
import {
  validateRoleIds,
  buildUserRoleCreateData,
} from "./user-validation";

@Injectable()
export class UserRoleService {
  /**
   * 为用户分配角色（全量替换）
   *
   * **先校验后删除**：校验必须在 `deleteMany` 之前完成，避免错误路径
   * 依赖事务回滚来恢复旧关联。
   *
   * 校验规则见 {@link validateRoleIds}：停用角色只能保留已有关系。
   *
   * @param tx - Prisma 事务客户端
   * @param userId - 用户ID
   * @param roleIds - 角色ID字符串数组
   */
  async assignRoles(
    tx: Prisma.TransactionClient,
    userId: bigint,
    roleIds: string[],
  ): Promise<void> {
    // 防御未经 DTO 校验的调用方：null/undefined 不是合法角色列表，
    // 直接 map 会抛 TypeError 变成 500；这里显式拒绝并映射为 400。
    if (!Array.isArray(roleIds)) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "角色ID列表格式不正确",
      });
    }

    // 去重并规范化，避免重复 ID 导致校验数量不匹配或主键冲突
    const uniqueRoleIds = [...new Set(roleIds.map((id) => String(BigInt(id))))];

    if (uniqueRoleIds.length) {
      // 与角色删除串行化：删除侧会 FOR UPDATE 锁定角色行并统计成员，
      // 这里先取 FOR SHARE，避免「统计为 0 → 并发分配 → 角色仍被删除」留下
      // 指向已软删角色的关联（软删除不触发外键）。
      await tx.$queryRaw(
        Prisma.sql`
          SELECT role_id
          FROM sys_role
          WHERE role_id IN (${Prisma.join(
            uniqueRoleIds.map((id) => BigInt(id)),
          )})
          FOR SHARE
        `,
      );
      // 传入 userId：允许保留用户原有的停用角色关联
      await validateRoleIds(tx, uniqueRoleIds, userId);
    }

    await tx.sysUserRole.deleteMany({ where: { userId } });
    if (uniqueRoleIds.length) {
      await tx.sysUserRole.createMany({
        data: buildUserRoleCreateData(userId, uniqueRoleIds),
      });
    }
  }

  /**
   * 删除用户角色关联
   *
   * `sysUserRole` 的写入统一收口在这里：用户删除/批量删除都必须调用本方法，
   * 其他域不得直接写 user_role 关联表。
   *
   * @param tx - Prisma 事务客户端
   * @param userIds - 用户 ID 列表
   * @returns 删除的关联行数
   */
  async removeByUserIds(
    tx: Prisma.TransactionClient,
    userIds: bigint[],
  ): Promise<number> {
    const uniqueIds = [...new Set(userIds.map((id) => BigInt(id)))];
    if (uniqueIds.length === 0) return 0;

    const result = await tx.sysUserRole.deleteMany({
      where: { userId: { in: uniqueIds } },
    });
    return result.count;
  }
}

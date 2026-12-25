/**
 * @file 角色授权判定服务
 *
 * 集中角色操作的归属、成员层级、系统内置角色与数据范围校验，
 * 供角色 CRUD 与角色授权服务共用，避免授权边界散落在多个实现中。
 */

import { ForbiddenException, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { ERROR_CODES } from "@uniplate/contracts";
import type { CurrentUser } from "@uniplate/server-core";
import { CacheHelper, PrismaService } from "@uniplate/server-core";
import { areDeptsInDataScope } from "../rbac/data-scope-resolver";
import {
  findUserPermissions,
  userHasPermission,
} from "../rbac/queries/permission-query";
import {
  findRoleMemberIds,
  findUserRoleIdSet,
  findUserRoleLinks,
  findUserRoleIds,
  hasHigherRole,
  toRoleIdSet,
  userHasRole,
} from "../rbac/queries/role-membership-query";

/** 角色操作授权判定 */
@Injectable()
export class RoleAuthzService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cacheHelper: CacheHelper,
  ) {}

  /**
   * 非超管不能修改自己所属角色，避免通过 role:edit 给自己提权
   */
  async assertNotOwnRole(roleId: bigint, currentUser: CurrentUser) {
    if (currentUser.isAdmin) return;
    if (await userHasRole(this.prisma, BigInt(currentUser.id), roleId)) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "不能修改自己所属角色" });
    }
  }

  /**
   * 非超管不能操作「成员拥有更高权限」的角色
   *
   * 与用户域的 assertCanManageTargetRoles 对齐：停用/改名一个被高权用户
   * 使用的角色，会让这些用户立即失去全部权限（DoS），或把本应撤销的
   * 权限重新启用。操作者必须持有该角色所有成员的全部角色。
   */
  async assertCanManageRoleMembers(
    roleId: bigint,
    currentUser: CurrentUser,
  ) {
    if (currentUser.isAdmin) return;

    const operatorRoles = await findUserRoleIdSet(
      this.prisma,
      BigInt(currentUser.id),
    );
    const memberIds = await findRoleMemberIds(this.prisma, roleId);
    if (memberIds.length === 0) return;

    const memberRoles = await findUserRoleLinks(this.prisma, memberIds);
    if (
      hasHigherRole(
        operatorRoles,
        toRoleIdSet(memberRoles.map((item) => item.roleId)),
      )
    ) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "无权操作拥有更高权限成员的角色" });
    }
  }

  /**
   * 非超管不能修改系统内置角色的授权，避免绕过超管维护
   *
   * @param role - 目标角色（至少包含 isSystem）
   * @param currentUser - 当前登录用户
   * @param message - 被拒绝时的错误信息（读/写场景措辞不同）
   */
  assertCanModifySystemRole(
    role: { isSystem: boolean },
    currentUser: CurrentUser,
    message = "无权修改系统内置角色",
  ) {
    if (role.isSystem && !currentUser.isAdmin) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message });
    }
  }

  /**
   * 查询当前用户是否拥有指定权限
   *
   * 数据范围属于授权操作，不能仅凭 role:edit 修改；这里按数据库实时
   * 权限判断 system:role:grant，避免与控制器上的 role:edit 权限混淆。
   */
  async hasPermission(
    currentUser: CurrentUser,
    permission: string,
  ): Promise<boolean> {
    if (currentUser.isAdmin) return true;
    return userHasPermission(
      this.prisma,
      BigInt(currentUser.id),
      permission,
    );
  }

  /**
   * 查询操作者自身拥有的全部权限标识
   *
   * `system:role:grant` 是「委托授权」而不是「提权通道」：被授权人只能把
   * 自己已经拥有的权限继续授予他人，否则可以借角色分配绕过权限边界。
   *
   * @param currentUser - 当前登录用户
   * @param client - 查询客户端；事务内调用必须传入 tx，避免向连接池再借连接
   */
  async getUserPermissions(
    currentUser: CurrentUser,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<Set<string>> {
    if (currentUser.isAdmin) return new Set();
    return findUserPermissions(client, BigInt(currentUser.id));
  }

  /**
   * 查询操作者自身启用角色已获授的菜单 ID 集合
   *
   * 菜单授权时用于「创建者或可见性」校验：非超管只能分配自己创建的菜单，
   * 或已授权给自己启用角色的菜单，避免把他人维护的隐藏菜单授予下级角色。
   *
   * @param currentUser - 当前登录用户
   * @param menuIds - 待校验菜单 ID（用于收窄查询）
   * @param client - 查询客户端；事务内调用必须传入 tx，避免向连接池再借连接
   */
  async getVisibleMenuIds(
    currentUser: CurrentUser,
    menuIds: bigint[],
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<Set<string>> {
    if (currentUser.isAdmin || menuIds.length === 0) return new Set();
    const roleIds = await findUserRoleIds(
      client,
      BigInt(currentUser.id),
      "active",
    );
    if (roleIds.length === 0) return new Set();
    const rows = await client.sysRoleMenu.findMany({
      where: { roleId: { in: roleIds }, menuId: { in: menuIds } },
      select: { menuId: true },
    });
    return new Set(rows.map((row) => String(row.menuId)));
  }

  /**
   * 读取角色授权详情（菜单/部门）的归属校验
   *
   * 与 assignMenus/assignDepts 的写校验保持一致：非超管不能查看
   * 系统内置角色，也不能查看成员拥有更高权限的角色。
   *
   * @param role - 目标角色（至少包含 isSystem）
   * @param roleId - 角色ID
   * @param currentUser - 当前登录用户
   */
  async assertCanReadRoleGrants(
    role: { isSystem: boolean },
    roleId: bigint,
    currentUser: CurrentUser,
  ): Promise<void> {
    this.assertCanModifySystemRole(
      role,
      currentUser,
      "无权查看系统内置角色授权",
    );
    await this.assertCanManageRoleMembers(roleId, currentUser);
  }

  /**
   * 规范化部门 ID（去重 + 统一字符串形式）
   */
  normalizeDeptIds(deptIds: string[]): string[] {
    return [...new Set(deptIds.map((id) => String(BigInt(id))))];
  }

  /**
   * 校验部门 ID 均在操作者的数据权限范围内
   *
   * create 与 assignDepts 共用：非超管只能把部门授予到自己可见的数据范围，
   * 否则可绕过 role:grant 的授权边界扩大自定义数据权限。
   *
   * @param deptIds - 待校验的部门 ID 数组
   * @param currentUser - 当前登录用户
   * @param message - 越界时抛出的错误信息（读/写场景措辞不同）
   */
  async assertDeptIdsInDataScope(
    deptIds: string[],
    currentUser: CurrentUser,
    message = "不能分配超出自身数据权限范围的部门",
  ): Promise<void> {
    if (currentUser.isAdmin || deptIds.length === 0) return;
    // 批量解析：一次数据范围查询覆盖全部部门，避免循环内 N+1
    const uniqueDeptIds = this.normalizeDeptIds(deptIds);
    const allowed = await areDeptsInDataScope(
      uniqueDeptIds.map((id) => BigInt(id)),
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
    if (allowed.includes(false)) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message });
    }
  }
}

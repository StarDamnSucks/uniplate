/**
 * @file 角色授权服务
 *
 * 负责角色菜单授权、自定义数据权限部门授权及其策略校验。
 * `sys_role_menu` / `sys_role_dept` 的写入统一收口在本服务，
 * 角色 CRUD 通过组合本服务完成授权边界判定与关联清理。
 */

import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ERROR_CODES } from "@uniplate/contracts";
import type { CurrentUser } from "@uniplate/server-core";
import { PrismaService, findOrThrow } from "@uniplate/server-core";
import { RbacCacheService } from "../rbac/rbac-cache.service";
import { NOT_DELETED_DEPT_FILTER, NOT_DELETED_ROLE_FILTER } from "../rbac/relation-filters";
import { RoleAuthzService } from "./role-authz.service";

/** 角色授权服务 */
@Injectable()
export class RoleGrantService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbacCache: RbacCacheService,
    private readonly authz: RoleAuthzService,
  ) {}

  /**
   * 创建角色前的授权边界校验
   *
   * 除 dataScope=5（仅本人）外都属于数据授权：1（全部）、2（自定义，
   * 即使暂未选部门）、3（本部门）、4（本部门及以下）都会放宽数据可见范围，
   * 不能仅凭 role:add 创建，否则可绕过 role:grant 的授权边界。
   * 与 assignDepts 保持一致：create 携带部门同样属于数据授权，
   * 非超管不能借 role:add 创建覆盖自己不可见部门的角色。
   *
   * @param dataScope - 创建后的数据权限范围
   * @param deptIds - 创建时携带的部门 ID 数组
   * @param currentUser - 当前登录用户
   */
  async assertCanCreateWithGrants(
    dataScope: number,
    deptIds: string[] | undefined,
    currentUser: CurrentUser,
  ): Promise<void> {
    // 只有「仅本人」不扩大数据边界，其余范围（含 3/4）都必须具备授权权限
    const needsGrant = dataScope !== 5 || (deptIds?.length ?? 0) > 0;
    if (
      needsGrant &&
      !(await this.authz.hasPermission(currentUser, "system:role:grant"))
    ) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "创建非仅本人数据权限角色需要 system:role:grant 权限" });
    }
    if (deptIds?.length && dataScope !== 2) {
      throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "仅自定义数据权限可分配部门" });
    }
    if (deptIds?.length) {
      await this.authz.assertDeptIdsInDataScope(deptIds, currentUser);
    }
  }

  /**
   * 修改角色数据权限范围前的授权校验
   *
   * 数据范围变更等同数据授权，必须额外具备 system:role:grant。
   *
   * @param existingDataScope - 角色当前数据权限范围
   * @param nextDataScope - 本次更新的数据权限范围（未传表示不修改）
   * @param currentUser - 当前登录用户
   */
  async assertCanChangeDataScope(
    existingDataScope: number,
    nextDataScope: number | undefined,
    currentUser: CurrentUser,
  ): Promise<void> {
    if (
      nextDataScope !== undefined &&
      nextDataScope !== existingDataScope &&
      !(await this.authz.hasPermission(currentUser, "system:role:grant"))
    ) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "修改数据权限范围需要 system:role:grant 权限" });
    }
  }

  /**
   * 在事务内校验并全量替换角色的自定义部门
   *
   * 校验规则：「停用部门只允许保留已有授权，不允许新增」。
   *
   * 不能一律要求 `status=1`：`getRoleDepts` 会回显含停用的部门
   * （否则编辑保存会静默丢掉原有授权），一律拒绝会让这类角色的
   * 任何部门授权变更都 400；只拦「新增」既关闭了 API 层绕过 UI
   * 写入停用部门的口子，也不影响存量数据。
   *
   * @param tx - Prisma 事务客户端
   * @param roleId - 角色ID
   * @param deptIds - 部门 ID 数组
   */
  async replaceRoleDepts(
    tx: Prisma.TransactionClient,
    roleId: bigint,
    deptIds: string[],
  ): Promise<void> {
    const uniqueDeptIds = this.authz.normalizeDeptIds(deptIds);

    if (uniqueDeptIds.length > 0) {
      // 先锁定部门行，再读写角色-部门关联：部门删除事务的顺序是
      // 「advisory lock → 部门行 FOR UPDATE → 关联表」，这里必须保持
      // 「部门行 → 关联表」的相同顺序，否则并发时会交叉等待形成死锁。
      const locked = await tx.$queryRaw<Array<{ dept_id: bigint }>>(
        Prisma.sql`
          SELECT dept_id
          FROM sys_dept
          WHERE dept_id IN (${Prisma.join(
            uniqueDeptIds.map((id) => BigInt(id)),
          )})
            AND deleted_at IS NULL
          FOR SHARE
        `,
      );
      if (locked.length !== uniqueDeptIds.length) {
        throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "部分部门不存在或已停用" });
      }

      // 软删除扩展会自动过滤已删除部门：查不到即视为不存在
      const depts = await tx.sysDept.findMany({
        where: { deptId: { in: uniqueDeptIds.map((id) => BigInt(id)) } },
        select: { deptId: true, status: true },
      });
      const statusById = new Map(
        depts.map((dept) => [String(dept.deptId), dept.status]),
      );

      const needsExistingLink = uniqueDeptIds.some((id) => {
        const status = statusById.get(String(BigInt(id)));
        return status !== undefined && status !== 1;
      });

      const existingIds = needsExistingLink
        ? new Set(
            (
              await tx.sysRoleDept.findMany({
                where: { roleId },
                select: { deptId: true },
              })
            ).map((row) => String(row.deptId)),
          )
        : new Set<string>();

      const illegal = uniqueDeptIds.filter((id) => {
        const key = String(BigInt(id));
        const status = statusById.get(key);
        if (status === undefined) return true; // 不存在（含软删除）
        if (status === 1) return false; // 启用部门，可自由授权
        return !existingIds.has(key); // 停用部门：仅允许保留已有授权
      });
      if (illegal.length > 0) {
        throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "部分部门不存在或已停用" });
      }
    }

    await tx.sysRoleDept.deleteMany({ where: { roleId } });
    if (uniqueDeptIds.length > 0) {
      await tx.sysRoleDept.createMany({
        data: uniqueDeptIds.map((deptId) => ({
          roleId,
          deptId: BigInt(deptId),
        })),
      });
    }
  }

  /**
   * 在事务内清理角色自定义部门授权
   *
   * @param tx - Prisma 事务客户端
   * @param roleId - 角色ID
   */
  async clearRoleDepts(
    tx: Prisma.TransactionClient,
    roleId: bigint,
  ): Promise<void> {
    await tx.sysRoleDept.deleteMany({ where: { roleId } });
  }

  /**
   * 在事务内清理角色的菜单与部门授权
   *
   * 供角色删除流程调用，确保关联表写入仍只发生在授权服务。
   *
   * @param tx - Prisma 事务客户端
   * @param roleId - 角色ID
   */
  async clearRoleGrants(
    tx: Prisma.TransactionClient,
    roleId: bigint,
  ): Promise<void> {
    await tx.sysRoleMenu.deleteMany({ where: { roleId } });
    await tx.sysRoleDept.deleteMany({ where: { roleId } });
  }

  /**
   * 获取角色关联的菜单ID列表
   *
   * 授权详情等同 RBAC 配置地图，读取边界与写入一致：必须同时通过
   * 系统内置角色与成员层级校验，避免持有 role:grant 的普通账号
   * 枚举更高权角色的授权。
   *
   * @param roleId - 角色ID
   * @param currentUser - 当前登录用户
   * @returns 菜单ID数组
   */
  async getRoleMenus(roleId: bigint, currentUser: CurrentUser) {
    const role = await findOrThrow(
      (args: Prisma.SysRoleFindUniqueArgs) =>
        this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.authz.assertCanReadRoleGrants(role, roleId, currentUser);

    const roleMenus = await this.prisma.sysRoleMenu.findMany({
      where: { roleId },
      select: { menuId: true },
    });
    return roleMenus.map((rm: { menuId: bigint }) => String(rm.menuId));
  }

  /**
   * 删除部门授权（由部门删除流程调用）
   *
   * `sysRoleDept` 的写入统一收口在 role 域：dept 域删除部门时必须在
   * 同一事务内调用本方法，由 role 域统计受影响角色并清理关联，
   * 避免跨域直接 `tx.sysRoleDept.deleteMany`。
   *
   * @param tx - Prisma 事务客户端（调用方需已持有部门行锁）
   * @param deptId - 被删除的部门 ID
   * @returns 受影响角色名称（去重，按查询顺序）
   */
  async removeDeptGrants(
    tx: Prisma.TransactionClient,
    deptId: bigint,
  ): Promise<string[]> {
    const affected = await tx.sysRoleDept.findMany({
      where: { deptId, role: NOT_DELETED_ROLE_FILTER },
      select: { role: { select: { roleName: true } } },
    });
    const names = [...new Set(affected.map((item) => item.role.roleName))];

    await tx.sysRoleDept.deleteMany({ where: { deptId } });
    return names;
  }

  /**
   * 获取角色自定义数据权限的部门 ID 列表
   *
   * 返回的部门就是角色的数据权限边界，除归属校验外还要保证
   * 非超管只能看到自己数据范围内的部门，否则读取接口会成为
   * 绕过数据隔离的枚举通道。
   *
   * @param roleId - 角色ID
   * @param currentUser - 当前登录用户
   * @returns 部门 ID 字符串数组
   */
  async getRoleDepts(
    roleId: bigint,
    currentUser: CurrentUser,
  ): Promise<string[]> {
    const role = await findOrThrow(
      (args: Prisma.SysRoleFindUniqueArgs) =>
        this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.authz.assertCanReadRoleGrants(role, roleId, currentUser);

    const rows = await this.prisma.sysRoleDept.findMany({
      // 过滤历史遗留的已删除部门关联，避免前端回显后被后端校验拒绝
      where: { roleId, dept: NOT_DELETED_DEPT_FILTER },
      select: { deptId: true },
    });
    const deptIds = rows.map((row: { deptId: bigint }) => String(row.deptId));
    await this.authz.assertDeptIdsInDataScope(
      deptIds,
      currentUser,
      "无权查看超出自身数据权限范围的部门授权",
    );
    return deptIds;
  }

  /**
   * 在事务内锁定未删除的角色行
   *
   * 加锁顺序必须与角色删除事务一致（角色行 → 关联表）：删除侧持有
   * `FOR UPDATE` 时本查询会等待，待其提交后因 `deleted_at IS NULL`
   * 查不到行而抛出 404；反之本事务先拿到 `FOR SHARE`，删除侧会等待
   * 授权写入完成，避免给已删除角色留下关联。
   *
   * @param tx - Prisma 事务客户端
   * @param roleId - 角色ID
   */
  private async lockRoleRow(
    tx: Prisma.TransactionClient,
    roleId: bigint,
  ): Promise<void> {
    const locked = await tx.$queryRaw<Array<{ role_id: bigint }>>(
      Prisma.sql`
        SELECT role_id
        FROM sys_role
        WHERE role_id = ${roleId}
          AND deleted_at IS NULL
        FOR SHARE
      `,
    );
    if (locked.length === 0) {
      throw new NotFoundException({ code: ERROR_CODES.ROLE_NOT_FOUND, message: "角色不存在" });
    }
  }

  /**
   * 分配角色自定义数据权限部门（全量替换）
   *
   * 仅在 dataScope=2（自定义）时生效；变更后清除该角色用户的权限/数据权限缓存。
   *
   * @param roleId - 角色ID
   * @param deptIds - 部门 ID 数组
   */
  async assignDepts(
    roleId: bigint,
    deptIds: string[],
    currentUser: CurrentUser,
  ) {
    const role = await findOrThrow(
      (args: Prisma.SysRoleFindUniqueArgs) =>
        this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.authz.assertNotOwnRole(roleId, currentUser);
    this.authz.assertCanModifySystemRole(role, currentUser);
    // 与 update 一致：清空/缩小一个被高权成员使用的角色权限等同于 DoS
    await this.authz.assertCanManageRoleMembers(roleId, currentUser);

    // 与 update 规则保持一致：仅自定义数据权限允许分配非空部门，空数组用于清空
    if (deptIds.length > 0 && role.dataScope !== 2) {
      throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "仅自定义数据权限可分配部门" });
    }

    // 非超管只能把部门授予到自己可见的数据范围内，避免借 grant 扩大数据边界
    await this.authz.assertDeptIdsInDataScope(deptIds, currentUser);

    await this.prisma.$transaction(async (tx) => {
      // 与角色删除事务保持相同的加锁顺序「角色行 → 关联表」：
      // 删除侧先 FOR UPDATE 锁角色行再清理授权，这里先取 FOR SHARE，
      // 删除先提交时本事务等待后查不到未删除角色，直接返回 404，
      // 而不是把关联表写入的外键冲突暴露成 500。
      await this.lockRoleRow(tx, roleId);
      await this.replaceRoleDepts(tx, roleId, deptIds);
    });

    await this.rbacCache.invalidateFor({
      entity: "role",
      id: roleId,
      fields: ["depts"],
    });

    return { success: true };
  }

  /**
   * 分配角色菜单（全量替换）
   *
   * 使用事务保证原子性：先删除旧关联，再写入新关联
   *
   * @param roleId - 角色ID
   * @param menuIds - 菜单ID数组
   */
  async assignMenus(
    roleId: bigint,
    menuIds: string[],
    currentUser: CurrentUser,
  ) {
    const role = await findOrThrow(
      (args: Prisma.SysRoleFindUniqueArgs) =>
        this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.authz.assertNotOwnRole(roleId, currentUser);
    this.authz.assertCanModifySystemRole(role, currentUser);
    // 与 update 一致：清空/改写一个被高权成员使用的角色菜单等同于 DoS
    await this.authz.assertCanManageRoleMembers(roleId, currentUser);

    // 去重并规范化，避免重复 ID 导致校验数量不匹配或主键冲突
    const uniqueMenuIds = [...new Set(menuIds.map((id) => String(BigInt(id))))];

    await this.prisma.$transaction(async (tx) => {
      // 先锁角色行（与角色删除事务同序），再做菜单行锁与关联表写入
      await this.lockRoleRow(tx, roleId);

      // 在同一事务内锁定菜单行，防止校验通过后被并发软删产生脏授权
      if (uniqueMenuIds.length > 0) {
        const rows = await tx.$queryRaw<
          Array<{
            menu_id: bigint;
            permission: string | null;
            creator_id: bigint | null;
          }>
        >(
          Prisma.sql`
            SELECT menu_id, permission, creator_id
            FROM sys_menu
            WHERE menu_id IN (${Prisma.join(
              uniqueMenuIds.map((id) => BigInt(id)),
            )})
              AND deleted_at IS NULL
            FOR SHARE
          `,
        );
        if (rows.length !== uniqueMenuIds.length) {
          throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "部分菜单不存在" });
        }
        if (!currentUser.isAdmin) {
          const owned = await this.authz.getUserPermissions(currentUser, tx);
          const missing = rows.filter(
            (row) => row.permission && !owned.has(row.permission),
          );
          if (missing.length > 0) {
            throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "不能授予自身不具备的权限" });
          }

          // 不能把他人的、自己也看不到的菜单（如未分配入口、隐藏页面）
          // 分配给可管理的角色：只允许自己创建的菜单或已授权给自身角色的菜单。
          const notOwned = rows.filter(
            (row) =>
              row.creator_id == null ||
              String(row.creator_id) !== currentUser.id,
          );
          if (notOwned.length > 0) {
            const visibleMenuIds = await this.authz.getVisibleMenuIds(
              currentUser,
              notOwned.map((row) => row.menu_id),
              tx,
            );
            const invisible = notOwned.filter(
              (row) => !visibleMenuIds.has(String(row.menu_id)),
            );
            if (invisible.length > 0) {
              throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "不能分配自己未创建或不可见的菜单" });
            }
          }
        }
      }

      await tx.sysRoleMenu.deleteMany({ where: { roleId } });
      if (uniqueMenuIds.length > 0) {
        await tx.sysRoleMenu.createMany({
          data: uniqueMenuIds.map((menuId) => ({
            roleId,
            menuId: BigInt(menuId),
          })),
        });
      }
    });

    // 只清除关联了该角色的用户的权限缓存，而非清除全部
    await this.rbacCache.invalidateFor({
      entity: "role",
      id: roleId,
      fields: ["menus"],
    });

    return { success: true };
  }
}

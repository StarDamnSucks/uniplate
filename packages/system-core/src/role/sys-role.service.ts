/**
 * @file 角色管理服务
 *
 * 提供角色 CRUD 业务逻辑。
 * 角色用于 RBAC 权限控制，每个角色可关联多个权限和菜单。
 * 角色的数据权限范围（dataScope）决定该角色用户可访问的数据范围。
 */

import {
  Injectable,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import type { DtoConforms, Expect } from "@uniplate/server-core";
import { CacheHelper } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { RbacCacheService, type RoleCacheField } from "../rbac/rbac-cache.service";
import { areDeptsInDataScope } from "../rbac/data-scope-resolver";
import { findOrThrow } from "@uniplate/server-core";
import { handlePrismaError } from "@uniplate/server-core";
import { paginatedQuery } from "@uniplate/server-core";
import { buildOrderBy } from "@uniplate/server-core";
import type { PaginatedResult } from "@uniplate/server-core";
import { buildRoleFilters, ROLE_SORT_WHITELIST } from "./dto/role-filter";
import { NOT_DELETED_DEPT_FILTER, NOT_DELETED_ROLE_FILTER } from "../rbac/relation-filters";
import { pickDefined } from "@uniplate/server-core";
import { ListRoleDto } from "./dto/list-role.dto";
import { CreateRoleDto } from "./dto/create-role.dto";
import { UpdateRoleDto } from "./dto/update-role.dto";
import type { CurrentUser } from "@uniplate/server-core";
import type {
  RoleOptionDto,
  RoleResponseDto,
} from "./dto/role-response.dto";

/** 角色响应字段（排除生成列 roleKeySearch） */
const ROLE_SELECT = {
  roleId: true,
  roleName: true,
  roleKey: true,
  roleSort: true,
  dataScope: true,
  status: true,
  isSystem: true,
  remark: true,
  creatorId: true,
  createTime: true,
  updaterId: true,
  updateTime: true,
  deletedAt: true,
} satisfies Prisma.SysRoleSelect;

type RoleListItem = Prisma.SysRoleGetPayload<{ select: typeof ROLE_SELECT }>;

/** 编译期断言：ROLE_SELECT 序列化后的字段与类型必须与 RoleResponseDto 完全一致 */
type _RoleSelectMatchesDto = Expect<DtoConforms<RoleListItem, RoleResponseDto>>;

/** 角色选项查询字段 */
const ROLE_OPTION_SELECT = {
  roleId: true,
  roleName: true,
  roleKey: true,
} satisfies Prisma.SysRoleSelect;

/** 编译期断言：选项接口的返回结构与 RoleOptionDto 一致 */
type _RoleOptionMatchesDto = Expect<
  DtoConforms<
    Prisma.SysRoleGetPayload<{ select: typeof ROLE_OPTION_SELECT }>,
    RoleOptionDto
  >
>;

@Injectable()
export class SysRoleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbacCache: RbacCacheService,
    private readonly cacheHelper: CacheHelper,
  ) {}

  /**
   * 非超管不能修改自己所属角色，避免通过 role:edit 给自己提权
   */
  private async assertNotOwnRole(roleId: bigint, currentUser: CurrentUser) {
    if (currentUser.isAdmin) return;
    const owned = await this.prisma.sysUserRole.findMany({
      where: { userId: BigInt(currentUser.id), roleId },
      select: { roleId: true },
    });
    if (owned.length > 0) {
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
  private async assertCanManageRoleMembers(
    roleId: bigint,
    currentUser: CurrentUser,
  ) {
    if (currentUser.isAdmin) return;

    const operatorRoles = new Set(
      (
        await this.prisma.sysUserRole.findMany({
          where: { userId: BigInt(currentUser.id) },
          select: { roleId: true },
        })
      ).map((item) => String(item.roleId)),
    );
    const members = await this.prisma.sysUserRole.findMany({
      where: { roleId },
      select: { userId: true },
    });
    if (members.length === 0) return;

    const memberRoles = await this.prisma.sysUserRole.findMany({
      where: { userId: { in: members.map((item) => item.userId) } },
      select: { roleId: true },
    });
    const hasHigherRole = memberRoles.some(
      (item) => !operatorRoles.has(String(item.roleId)),
    );
    if (hasHigherRole) {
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
  private assertCanModifySystemRole(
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
  private async hasPermission(
    currentUser: CurrentUser,
    permission: string,
  ): Promise<boolean> {
    if (currentUser.isAdmin) return true;
    const rows = await this.prisma.$queryRaw<Array<{ allowed: number }>>`
      SELECT 1 AS allowed
      FROM sys_user_role ur
      INNER JOIN sys_role r ON ur.role_id = r.role_id
      INNER JOIN sys_role_menu rm ON ur.role_id = rm.role_id
      INNER JOIN sys_menu m ON rm.menu_id = m.menu_id
      WHERE ur.user_id = ${BigInt(currentUser.id)}
        AND r.status = 1
        AND r.deleted_at IS NULL
        AND m.status = 1
        AND m.deleted_at IS NULL
        AND m.permission = ${permission}
      LIMIT 1
    `;
    return rows.length > 0;
  }

  /**
   * 查询操作者自身拥有的全部权限标识
   *
   * `system:role:grant` 是「委托授权」而不是「提权通道」：被授权人只能把
   * 自己已经拥有的权限继续授予他人，否则可以借角色分配绕过权限边界。
   */
  private async getUserPermissions(
    currentUser: CurrentUser,
  ): Promise<Set<string>> {
    if (currentUser.isAdmin) return new Set();
    const rows = await this.prisma.$queryRaw<Array<{ permission: string }>>`
      SELECT DISTINCT m.permission
      FROM sys_user_role ur
      INNER JOIN sys_role r ON ur.role_id = r.role_id
      INNER JOIN sys_role_menu rm ON ur.role_id = rm.role_id
      INNER JOIN sys_menu m ON rm.menu_id = m.menu_id
      WHERE ur.user_id = ${BigInt(currentUser.id)}
        AND r.status = 1
        AND r.deleted_at IS NULL
        AND m.status = 1
        AND m.deleted_at IS NULL
        AND m.permission IS NOT NULL
        AND m.permission <> ''
    `;
    return new Set(rows.map((row) => row.permission));
  }

  /** 获取表单选项用的启用角色列表 */
  async listOptions() {
    return this.prisma.sysRole.findMany({
      where: { status: 1 },
      select: ROLE_OPTION_SELECT,
      orderBy: [{ roleSort: "asc" }, { roleId: "asc" }],
    });
  }

  /** 查询角色列表（支持分页，软删除扩展自动过滤已删除记录） */
  async list(query?: ListRoleDto): Promise<PaginatedResult<RoleListItem>> {
    return paginatedQuery(
      (args) => this.prisma.sysRole.findMany({ ...args, select: ROLE_SELECT }),
      (args) => this.prisma.sysRole.count(args),
      { ...buildRoleFilters(query ?? {}) },
      query,
      buildOrderBy(
        query,
        ROLE_SORT_WHITELIST,
        [{ roleSort: "asc" }, { roleId: "asc" }],
        "roleId",
      ),
    );
  }

  /**
   * 创建角色
   *
   * @param data - 角色数据（roleName, roleKey, roleSort, dataScope, status, remark）
   * @param currentUser - 当前登录用户
   * @returns 创建的角色对象
   */
  async create(
    data: CreateRoleDto,
    currentUser: CurrentUser,
  ): Promise<RoleListItem> {
    const existing = await this.prisma.sysRole.findFirst({
      where: { roleKey: data.roleKey },
      select: { roleId: true },
    });
    if (existing) {
      throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "角色标识已存在" });
    }

    const dataScope = data.dataScope ?? 5;
    // dataScope=1（全部数据）与 dataScope=2（自定义，即使暂未选部门）
    // 都属于数据授权，不能仅凭 role:add 创建，否则可绕过 role:grant 的授权边界。
    const needsGrant =
      dataScope === 1 || dataScope === 2 || (data.deptIds?.length ?? 0) > 0;
    if (needsGrant && !(await this.hasPermission(currentUser, "system:role:grant"))) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "创建全部/自定义数据权限角色需要 system:role:grant 权限" });
    }
    if (data.deptIds?.length && dataScope !== 2) {
      throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "仅自定义数据权限可分配部门" });
    }
    // 与 assignDepts 保持一致：create 携带部门同样属于数据授权，
    // 非超管不能借 role:add 创建覆盖自己不可见部门的角色。
    if (data.deptIds?.length) {
      await this.assertDeptIdsInDataScope(data.deptIds, currentUser);
    }

    try {
      // 角色与部门关联在同一事务内写入，避免出现“角色已建但部门分配失败”
      return await this.prisma.$transaction(async (tx) => {
        const role = await tx.sysRole.create({
          data: {
            roleName: data.roleName, // 角色名称
            roleKey: data.roleKey, // 角色标识（如 admin、editor）
            roleSort: data.roleSort ?? 0, // 显示排序
            dataScope, // 数据权限范围（1=全部）
            status: data.status ?? 1, // 状态（1=正常）
            remark: data.remark, // 备注（可为空）
          },
          select: ROLE_SELECT,
        });

        if (data.deptIds !== undefined) {
          await this.replaceRoleDepts(tx, role.roleId, data.deptIds);
        }

        return role;
      });
    } catch (e: unknown) {
      handlePrismaError(e, { uniqueMessage: "角色标识已存在" });
    }
  }

  /**
   * 更新角色信息
   *
   * @param id - 角色ID
   * @param data - 更新数据
   * @returns 更新后的角色对象
   */
  async update(
    id: bigint,
    data: UpdateRoleDto,
    currentUser: CurrentUser,
  ): Promise<RoleListItem> {
    // 检查角色是否存在（C4: 防止对已软删除角色更新导致 500 错误）
    const existing = await findOrThrow(
      (args) => this.prisma.sysRole.findUnique({ ...args, select: ROLE_SELECT }),
      { roleId: id },
      "角色",
    );

    await this.assertNotOwnRole(id, currentUser);
    this.assertCanModifySystemRole(existing, currentUser);
    await this.assertCanManageRoleMembers(id, currentUser);

    if (existing.isSystem) {
      if (data.roleKey !== undefined && data.roleKey !== existing.roleKey) {
        throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "系统内置角色不允许修改权限标识" });
      }
      if (data.status === 0) {
        throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "系统内置角色不允许停用" });
      }
      if (data.roleName !== undefined && data.roleName !== existing.roleName) {
        throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "系统内置角色不允许修改名称" });
      }
      if (
        data.dataScope !== undefined &&
        data.dataScope !== existing.dataScope
      ) {
        throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "系统内置角色不允许修改数据权限范围" });
      }
    }

    if (data.roleKey && data.roleKey !== existing.roleKey) {
      const duplicate = await this.prisma.sysRole.findFirst({
        where: { roleKey: data.roleKey, roleId: { not: id } },
        select: { roleId: true },
      });
      if (duplicate) {
        throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "角色标识已存在" });
      }
    }

    // 数据范围变更等同数据授权，必须额外具备 system:role:grant
    if (
      data.dataScope !== undefined &&
      data.dataScope !== existing.dataScope &&
      !(await this.hasPermission(currentUser, "system:role:grant"))
    ) {
      throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "修改数据权限范围需要 system:role:grant 权限" });
    }

    // 显式提取允许更新的字段，防止批量赋值攻击
    const updateData = pickDefined(data, [
      "roleName",
      "roleKey",
      "roleSort",
      "dataScope",
      "status",
      "remark",
    ]) as Prisma.SysRoleUpdateInput;
    try {
      const result = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.sysRole.update({
          where: { roleId: id },
          data: updateData,
          select: ROLE_SELECT,
        });

        // 移出自定义范围时清理旧部门，避免将来切回 scope=2 复活旧授权。
        // 部门授权统一走 PUT /sys-roles/:id/depts（需要 system:role:grant）。
        if (data.dataScope !== undefined && data.dataScope !== 2) {
          await tx.sysRoleDept.deleteMany({ where: { roleId: id } });
        }

        return updated;
      });

      // 当 dataScope/status 变更时，清理关联用户的权限缓存
      if (data.dataScope !== undefined || data.status !== undefined) {
        const fields: RoleCacheField[] = [];
        if (data.dataScope !== undefined) fields.push("dataScope");
        if (data.status !== undefined) fields.push("status");
        await this.rbacCache.invalidateFor({ entity: "role", id, fields });
      }

      return result;
    } catch (e: unknown) {
      handlePrismaError(e, {
        uniqueMessage: "角色标识已存在",
        notFoundMessage: "角色不存在",
      });
    }
  }

  async remove(id: bigint, currentUser: CurrentUser) {
    const role = await findOrThrow(
      (args) => this.prisma.sysRole.findUnique(args),
      { roleId: id },
      "角色",
    );
    await this.assertNotOwnRole(id, currentUser);
    this.assertCanModifySystemRole(role, currentUser);

    // 禁止删除系统内置角色
    if (role.isSystem) {
      throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: "系统内置角色不允许删除" });
    }

    // 使用事务保证原子性：锁定角色行 → 统计成员 → 清除菜单/部门关联 → 标记删除。
    // 角色行锁与 assignRoles 的 FOR SHARE 串行化，避免「统计为 0 后又被并发分配」。
    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ role_id: bigint }>>`
        SELECT role_id
        FROM sys_role
        WHERE role_id = ${id}
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new NotFoundException({ code: ERROR_CODES.ROLE_NOT_FOUND, message: "角色不存在" });
      }

      const userRoleCount = await tx.sysUserRole.count({
        where: { roleId: id },
      });
      if (userRoleCount > 0) {
        throw new ConflictException({ code: ERROR_CODES.ROLE_CONFLICT, message: `有 ${userRoleCount} 个用户关联此角色，无法删除` });
      }

      await tx.sysRoleMenu.deleteMany({ where: { roleId: id } });
      await tx.sysRoleDept.deleteMany({ where: { roleId: id } });
      await tx.sysRole.update({
        where: { roleId: id },
        data: { deletedAt: new Date() },
      });
    });

    return { success: true };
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
      (args) => this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.assertCanReadRoleGrants(role, roleId, currentUser);

    const roleMenus = await this.prisma.sysRoleMenu.findMany({
      where: { roleId },
      select: { menuId: true },
    });
    return roleMenus.map((rm: { menuId: bigint }) => String(rm.menuId));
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
  private async assertCanReadRoleGrants(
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
  private normalizeDeptIds(deptIds: string[]): string[] {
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
  private async assertDeptIdsInDataScope(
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

  /**
   * 在事务内校验并全量替换角色的自定义部门
   *
   * 校验规则：「停用部门只允许保留已有授权，不允许新增」。
   *
   * 不能一律要求 `status=1`：`getRoleDepts` 会回显含停用的部门
   * （否则编辑保存会静默丢掉原有授权），一律拒绝会让这类角色的
   * 任何部门授权变更都 400；只拦「新增」既关闭了 API 层绕过 UI
   * 写入停用部门的口子，也不影响存量数据。
   */
  private async replaceRoleDepts(
    tx: Prisma.TransactionClient,
    roleId: bigint,
    deptIds: string[],
  ): Promise<void> {
    const uniqueDeptIds = this.normalizeDeptIds(deptIds);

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
      (args) => this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.assertCanReadRoleGrants(role, roleId, currentUser);

    const rows = await this.prisma.sysRoleDept.findMany({
      // 过滤历史遗留的已删除部门关联，避免前端回显后被后端校验拒绝
      where: { roleId, dept: NOT_DELETED_DEPT_FILTER },
      select: { deptId: true },
    });
    const deptIds = rows.map((row: { deptId: bigint }) => String(row.deptId));
    await this.assertDeptIdsInDataScope(
      deptIds,
      currentUser,
      "无权查看超出自身数据权限范围的部门授权",
    );
    return deptIds;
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
      (args) => this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.assertNotOwnRole(roleId, currentUser);
    this.assertCanModifySystemRole(role, currentUser);
    // 与 update 一致：清空/缩小一个被高权成员使用的角色权限等同于 DoS
    await this.assertCanManageRoleMembers(roleId, currentUser);

    // 与 update 规则保持一致：仅自定义数据权限允许分配非空部门，空数组用于清空
    if (deptIds.length > 0 && role.dataScope !== 2) {
      throw new BadRequestException({ code: ERROR_CODES.ROLE_BAD_REQUEST, message: "仅自定义数据权限可分配部门" });
    }

    // 非超管只能把部门授予到自己可见的数据范围内，避免借 grant 扩大数据边界
    await this.assertDeptIdsInDataScope(deptIds, currentUser);

    await this.prisma.$transaction(async (tx) => {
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
      (args) => this.prisma.sysRole.findUnique(args),
      { roleId },
      "角色",
    );
    await this.assertNotOwnRole(roleId, currentUser);
    this.assertCanModifySystemRole(role, currentUser);
    // 与 update 一致：清空/改写一个被高权成员使用的角色菜单等同于 DoS
    await this.assertCanManageRoleMembers(roleId, currentUser);

    // 去重并规范化，避免重复 ID 导致校验数量不匹配或主键冲突
    const uniqueMenuIds = [...new Set(menuIds.map((id) => String(BigInt(id))))];

    await this.prisma.$transaction(async (tx) => {
      // 在同一事务内锁定菜单行，防止校验通过后被并发软删产生脏授权
      if (uniqueMenuIds.length > 0) {
        const rows = await tx.$queryRaw<
          Array<{ menu_id: bigint; permission: string | null }>
        >(
          Prisma.sql`
            SELECT menu_id, permission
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
          const owned = await this.getUserPermissions(currentUser);
          const missing = rows.filter(
            (row) => row.permission && !owned.has(row.permission),
          );
          if (missing.length > 0) {
            throw new ForbiddenException({ code: ERROR_CODES.ROLE_FORBIDDEN, message: "不能授予自身不具备的权限" });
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

/** 编译期断言：列表/创建的实际返回类型必须与响应 DTO 一致 */
type _RoleListReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysRoleService["list"]>>["rows"][number],
    RoleResponseDto
  >
>;
type _RoleCreateReturnMatchesDto = Expect<
  DtoConforms<Awaited<ReturnType<SysRoleService["create"]>>, RoleResponseDto>
>;
type _RoleOptionReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysRoleService["listOptions"]>>[number],
    RoleOptionDto
  >
>;

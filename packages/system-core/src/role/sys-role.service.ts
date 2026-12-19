/**
 * @file 角色管理服务
 *
 * 提供角色 CRUD 业务逻辑。角色用于 RBAC 权限控制，每个角色可关联多个权限和菜单。
 * 菜单/部门授权的读写与授权边界由 RoleGrantService 负责，角色操作归属校验由
 * RoleAuthzService 负责；本服务保留 controller 与部门域依赖的公开方法作为门面。
 */

import {
  Injectable,
  ConflictException,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import type { DtoConforms, Expect } from "@uniplate/server-core";
import { RbacCacheService, type RoleCacheField } from "../rbac/rbac-cache.service";
import { ERROR_CODES } from "@uniplate/contracts";
import { findOrThrow } from "@uniplate/server-core";
import { handlePrismaError } from "@uniplate/server-core";
import { paginatedQuery } from "@uniplate/server-core";
import { buildOrderBy } from "@uniplate/server-core";
import type { PaginatedResult } from "@uniplate/server-core";
import { pickDefined } from "@uniplate/server-core";
import { buildRoleFilters, ROLE_SORT_WHITELIST } from "./dto/role-filter";
import { ListRoleDto } from "./dto/list-role.dto";
import { CreateRoleDto } from "./dto/create-role.dto";
import { UpdateRoleDto } from "./dto/update-role.dto";
import type { CurrentUser } from "@uniplate/server-core";
import type {
  RoleOptionDto,
  RoleResponseDto,
} from "./dto/role-response.dto";
import { RoleAuthzService } from "./role-authz.service";
import { RoleGrantService } from "./role-grant.service";
import { findUserRoleIds } from "../rbac/queries/role-membership-query";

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

/** 角色管理门面服务 */
@Injectable()
export class SysRoleService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbacCache: RbacCacheService,
    private readonly roleGrantService: RoleGrantService,
    private readonly roleAuthzService: RoleAuthzService,
  ) {}

  /**
   * 获取表单选项用的启用角色列表
   *
   * 非超管只能授予自己已持有的角色（与用户域的 `assertCanAssignRoles`
   * 同口径），因此只返回数据库实时关联中启用且未删除的角色，
   * 避免低权账号通过选项接口枚举全部角色元数据。
   *
   * @param currentUser - 当前登录用户（可授予范围过滤，必填）
   */
  async listOptions(currentUser: CurrentUser) {
    let grantableRoleIds: bigint[] | undefined;
    if (!currentUser.isAdmin) {
      grantableRoleIds = await findUserRoleIds(
        this.prisma,
        BigInt(currentUser.id),
        "active",
      );
      if (grantableRoleIds.length === 0) return [];
    }

    return this.prisma.sysRole.findMany({
      where: {
        status: 1,
        ...(grantableRoleIds ? { roleId: { in: grantableRoleIds } } : {}),
      },
      select: ROLE_OPTION_SELECT,
      orderBy: [{ roleSort: "asc" }, { roleId: "asc" }],
    });
  }

  /** 查询角色列表（支持分页，软删除扩展自动过滤已删除记录） */
  async list(query?: ListRoleDto): Promise<PaginatedResult<RoleListItem>> {
    return paginatedQuery(
      (args: Prisma.SysRoleFindManyArgs) =>
        this.prisma.sysRole.findMany({ ...args, select: ROLE_SELECT }),
      (args: Prisma.SysRoleCountArgs) => this.prisma.sysRole.count(args),
      { ...buildRoleFilters(query ?? {}) },
      query,
      buildOrderBy(
        query,
        ROLE_SORT_WHITELIST,
        [{ roleSort: "asc" }, { roleId: "asc" }],
        "roleId",
      ) as Prisma.SysRoleOrderByWithRelationInput[],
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
    await this.roleGrantService.assertCanCreateWithGrants(
      dataScope,
      data.deptIds,
      currentUser,
    );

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
            ...(data.remark !== undefined ? { remark: data.remark } : {}), // 备注（可为空）
          },
          select: ROLE_SELECT,
        });

        if (data.deptIds !== undefined) {
          await this.roleGrantService.replaceRoleDepts(
            tx,
            role.roleId,
            data.deptIds,
          );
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
      (args: Prisma.SysRoleFindUniqueArgs) =>
        this.prisma.sysRole.findUnique({ ...args, select: ROLE_SELECT }),
      { roleId: id },
      "角色",
    );

    await this.roleAuthzService.assertNotOwnRole(id, currentUser);
    this.roleAuthzService.assertCanModifySystemRole(existing, currentUser);
    await this.roleAuthzService.assertCanManageRoleMembers(id, currentUser);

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

    await this.roleGrantService.assertCanChangeDataScope(
      existing.dataScope,
      data.dataScope,
      currentUser,
    );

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
          await this.roleGrantService.clearRoleDepts(tx, id);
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

  /** 删除角色（仅无成员的非系统角色，事务内软删并清理授权关联） */
  async remove(id: bigint, currentUser: CurrentUser) {
    const role = await findOrThrow(
      (args: Prisma.SysRoleFindUniqueArgs) =>
        this.prisma.sysRole.findUnique(args),
      { roleId: id },
      "角色",
    );
    await this.roleAuthzService.assertNotOwnRole(id, currentUser);
    this.roleAuthzService.assertCanModifySystemRole(role, currentUser);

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

      await this.roleGrantService.clearRoleGrants(tx, id);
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
   * @param roleId - 角色ID
   * @param currentUser - 当前登录用户
   * @returns 菜单ID数组
   */
  async getRoleMenus(roleId: bigint, currentUser: CurrentUser) {
    return this.roleGrantService.getRoleMenus(roleId, currentUser);
  }

  /**
   * 删除部门授权（由部门删除流程调用）
   *
   * @param tx - Prisma 事务客户端（调用方需已持有部门行锁）
   * @param deptId - 被删除的部门 ID
   * @returns 受影响角色名称（去重，按查询顺序）
   */
  async removeDeptGrants(
    tx: Prisma.TransactionClient,
    deptId: bigint,
  ): Promise<string[]> {
    return this.roleGrantService.removeDeptGrants(tx, deptId);
  }

  /**
   * 获取角色自定义数据权限的部门 ID 列表
   *
   * @param roleId - 角色ID
   * @param currentUser - 当前登录用户
   * @returns 部门 ID 字符串数组
   */
  async getRoleDepts(
    roleId: bigint,
    currentUser: CurrentUser,
  ): Promise<string[]> {
    return this.roleGrantService.getRoleDepts(roleId, currentUser);
  }

  /**
   * 分配角色自定义数据权限部门（全量替换）
   *
   * @param roleId - 角色ID
   * @param deptIds - 部门 ID 数组
   * @param currentUser - 当前登录用户
   */
  async assignDepts(
    roleId: bigint,
    deptIds: string[],
    currentUser: CurrentUser,
  ) {
    return this.roleGrantService.assignDepts(roleId, deptIds, currentUser);
  }

  /**
   * 分配角色菜单（全量替换）
   *
   * @param roleId - 角色ID
   * @param menuIds - 菜单ID数组
   * @param currentUser - 当前登录用户
   */
  async assignMenus(
    roleId: bigint,
    menuIds: string[],
    currentUser: CurrentUser,
  ) {
    return this.roleGrantService.assignMenus(roleId, menuIds, currentUser);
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

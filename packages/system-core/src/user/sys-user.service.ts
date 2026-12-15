/**
 * @file 用户管理服务
 *
 * 提供用户 CRUD 业务逻辑：
 * - 用户列表查询（支持条件筛选和数据权限过滤）
 * - 用户创建（密码自动哈希）
 * - 用户更新（密码可选哈希）
 * - 用户逻辑删除
 */

import {
  Injectable,
  ConflictException,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import * as bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { NOT_DELETED_ROLE_FILTER } from "../rbac/relation-filters";
import { CacheHelper } from "@uniplate/server-core";
import { RbacCacheService, type UserCacheField } from "../rbac/rbac-cache.service";
import {
  isDeptInDataScope,
  resolveAndApplyDataScope,
} from "../rbac/data-scope-resolver";
import { getPaginationArgs } from "@uniplate/server-core";
import { buildOrderBy } from "@uniplate/server-core";
import { handlePrismaError } from "@uniplate/server-core";
import { findOrThrow } from "@uniplate/server-core";
import { buildUserFilters, USER_SORT_WHITELIST } from "./dto/user-filter";
import { pickDefined } from "@uniplate/server-core";
import type { CurrentUser } from "@uniplate/server-core";
import { UserRoleService } from "./user-role.service";
import { CreateUserDto } from "./dto/create-user.dto";
import { UpdateUserDto } from "./dto/update-user.dto";
import { ResetUserPasswordDto } from "./dto/reset-user-password.dto";
import { ListUserDto } from "./dto/list-user.dto";
import { BatchRemoveUserDto } from "./dto/batch-remove-user.dto";
import { BatchUpdateUserStatusDto } from "./dto/batch-update-user-status.dto";
import { buildAnonymizedUserUpdate } from "./user-anonymization";

/**
 * 用户管理服务
 *
 * 处理用户相关的数据库操作
 */
/** bcrypt 哈希轮数 */
const BCRYPT_SALT_ROUNDS = 10;

/**
 * 按 P2002 冲突目标细分用户写事务的错误文案
 *
 * 创建/更新用户的事务里既有 `sys_user`（username 唯一），
 * 也有 `sys_user_role`（联合主键）。并发分配角色时主键冲突
 * 原先会被统一报成「用户名已存在」，误导排查方向。
 *
 * @param targets - Prisma 给出的冲突目标（字段名或约束名）
 * @returns 细分文案；无法识别时返回 undefined，由调用方回退默认文案
 */
function userUniqueMessage(targets: string[]): string | undefined {
  const joined = targets.join(" ").toLowerCase();
  if (joined.includes("role")) return "角色分配冲突，请重试";
  if (joined.includes("username")) return "用户名已存在";
  return undefined;
}

/** 用户查询返回字段（排除密码等敏感信息） */
const USER_SELECT = {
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
} as const;

@Injectable()
export class SysUserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cacheHelper: CacheHelper,
    private readonly rbacCache: RbacCacheService,
    private readonly userRoleService: UserRoleService,
  ) {}

  // ===================================================================
  // 私有辅助方法
  // ===================================================================

  /**
   * 查找用户，不存在则抛出 NotFoundException
   */
  private async findUserOrThrow(id: bigint) {
    return findOrThrow(
      (args) => this.prisma.sysUser.findUnique(args),
      { userId: id },
      "用户",
    );
  }

  /**
   * 按数据权限范围查找用户，不存在或无权访问时抛出 NotFoundException
   *
   * 超管不受数据权限限制，直接按主键查询；普通用户先注入 data scope 条件，
   * 避免通过直接拼 ID 绕过列表权限修改其他部门数据。
   */
  private async findUserInScopeOrThrow(id: bigint, currentUser: CurrentUser) {
    if (currentUser.isAdmin) {
      return this.findUserOrThrow(id);
    }

    const where: Prisma.SysUserWhereInput = { userId: id };
    await this.applyDataScopeFilter(where, currentUser);
    const user = await this.prisma.sysUser.findFirst({
      where,
      select: {
        userId: true,
        username: true,
        isAdmin: true,
        status: true,
        deptId: true,
      },
    });
    if (!user) {
      throw new NotFoundException({ code: ERROR_CODES.USER_NOT_FOUND, message: "用户不存在或无权操作" });
    }
    return user;
  }

  /**
   * 校验普通用户只能授予自己已拥有的角色
   *
   * 以数据库中的角色关联为准，避免 JWT 中 roleIds 过期导致越权授予。
   */
  private async assertCanAssignRoles(
    currentUser: CurrentUser,
    roleIds: string[] | undefined,
  ) {
    if (currentUser.isAdmin || !roleIds?.length) return;

    const operatorRoles = await this.prisma.sysUserRole.findMany({
      where: { userId: BigInt(currentUser.id) },
      select: { roleId: true },
    });
    const allowed = new Set(operatorRoles.map((item) => String(item.roleId)));
    const illegal = roleIds.some((id) => !allowed.has(String(BigInt(id))));
    if (illegal) {
      throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "不能授予自己未拥有的角色" });
    }
  }

  /**
   * 校验普通用户不能操作超级管理员账号
   */
  private assertNotManagingAdmin(
    target: { isAdmin: boolean },
    currentUser: CurrentUser,
  ) {
    if (target.isAdmin && !currentUser.isAdmin) {
      throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "无权操作超级管理员账号" });
    }
  }

  /** 查询用户当前拥有的角色 ID 集合 */
  private async getUserRoleIds(userId: bigint): Promise<Set<string>> {
    const roles = await this.prisma.sysUserRole.findMany({
      where: { userId },
      select: { roleId: true },
    });
    return new Set(roles.map((item) => String(item.roleId)));
  }

  /**
   * 校验操作者是否有权管理目标用户
   *
   * 密码重置、停用等敏感操作不能作用于拥有操作者未持有角色的用户，
   * 避免同部门低权限账号重置高权限账号密码后接管。
   */
  private async assertCanManageTargetRoles(
    targetUserId: bigint,
    currentUser: CurrentUser,
  ) {
    if (currentUser.isAdmin) return;

    const [operatorRoles, targetRoles] = await Promise.all([
      this.getUserRoleIds(BigInt(currentUser.id)),
      this.getUserRoleIds(targetUserId),
    ]);
    const hasHigherRole = [...targetRoles].some(
      (roleId) => !operatorRoles.has(roleId),
    );
    if (hasHigherRole) {
      throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "无权操作角色权限高于自己的用户" });
    }
  }

  /**
   * 批量校验多个目标用户的角色层级
   *
   * 一次查询目标角色，避免批量接口逐个查库；任一目标拥有操作者
   * 未持有的角色即整批拒绝。
   */
  private async assertCanManageTargetRolesMany(
    targetUserIds: bigint[],
    currentUser: CurrentUser,
  ) {
    if (currentUser.isAdmin || targetUserIds.length === 0) return;

    const [operatorRoles, targetRoles] = await Promise.all([
      this.getUserRoleIds(BigInt(currentUser.id)),
      this.prisma.sysUserRole.findMany({
        where: { userId: { in: targetUserIds } },
        select: { userId: true, roleId: true },
      }),
    ]);

    const rolesByUser = new Map<string, Set<string>>();
    for (const row of targetRoles) {
      const key = String(row.userId);
      const set = rolesByUser.get(key) ?? new Set<string>();
      set.add(String(row.roleId));
      rolesByUser.set(key, set);
    }

    for (const targetUserId of targetUserIds) {
      const targetRoleIds = rolesByUser.get(String(targetUserId));
      if (!targetRoleIds) continue;
      const hasHigherRole = [...targetRoleIds].some(
        (roleId) => !operatorRoles.has(roleId),
      );
      if (hasHigherRole) {
        throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "无权操作角色权限高于自己的用户" });
      }
    }
  }

  /** 校验目标部门是否在操作者的数据权限范围内 */
  private async assertCanAssignDept(
    deptId: string | null | undefined,
    currentUser: CurrentUser,
  ) {
    if (!deptId) return;
    const targetDeptId = BigInt(deptId);

    // 软删除扩展会自动过滤已删除部门；停用部门同样不允许挂载，
    // 否则用户会挂在「幽灵部门」上，数据范围解析出现异常。
    const dept = await this.prisma.sysDept.findUnique({
      where: { deptId: targetDeptId },
      select: { status: true },
    });
    if (!dept) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "部门不存在" });
    }
    if (dept.status !== 1) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "部门已停用" });
    }

    const allowed = await isDeptInDataScope(
      targetDeptId,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
    if (!allowed) {
      throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "无权将用户分配到该部门" });
    }
  }

  /**
   * 在写事务内锁定目标部门并复查未删除/启用
   *
   * 与部门删除的 `FOR UPDATE` 串行化：若删除先提交，本查询在等待后
   * 重新按最新行版本过滤，会因 `deleted_at` 非空而返回 0 行；
   * 若本事务先执行，删除侧的 `FOR UPDATE` 会等待用户写入完成，
   * 再复查用户数并拒绝删除。
   */
  private async lockDeptForWrite(
    tx: Prisma.TransactionClient,
    deptId: bigint,
  ) {
    const rows = await tx.$queryRaw<Array<{ dept_id: bigint }>>`
      SELECT dept_id
      FROM sys_dept
      WHERE dept_id = ${deptId}
        AND deleted_at IS NULL
        AND status = 1
      FOR SHARE
    `;
    if (rows.length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "部门不存在或已停用" });
    }
  }

  /** 清除用户权限缓存（RbacCacheService 内部已处理异常） */
  private invalidatePermissionCache(userId: bigint) {
    return this.rbacCache.invalidateFor({
      entity: "user",
      id: userId,
      fields: ["permissions"],
    });
  }

  /** 清除 JwtStrategy 使用的用户状态短缓存 */
  private invalidateUserStatusCache(userId: bigint) {
    return this.rbacCache.invalidateFor({
      entity: "user",
      id: userId,
      fields: ["status"],
    });
  }

  /**
   * 根据当前用户角色的数据权限范围，向 where 条件注入过滤条件
   *
   * 委托给 DataScopeResolver 处理缓存查询和过滤条件构建
   */
  private async applyDataScopeFilter(
    where: Prisma.SysUserWhereInput,
    currentUser: CurrentUser,
  ) {
    await resolveAndApplyDataScope(
      where,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
  }

  // ===================================================================
  // 公开方法
  // ===================================================================

  /**
   * 查询用户列表
   *
   * 支持按关键字（用户名/昵称模糊）、状态（精确）、邮箱（模糊）筛选，
   * 并根据当前用户角色的数据权限范围自动过滤结果
   *
   * @param query - 查询参数
   * @param currentUser - 当前登录用户（用于数据权限过滤，必填）
   * @returns 用户列表（排除密码等敏感字段）
   */
  async list(query: ListUserDto, currentUser: CurrentUser) {
    const where: Prisma.SysUserWhereInput = {
      ...buildUserFilters(query),
    };

    // L24: 必填参数，避免调用方漏传时静默退化为「全量数据」
    await this.applyDataScopeFilter(where, currentUser);

    const { skip, take, pageNum, pageSize } = getPaginationArgs(query);

    // 白名单外排序字段在这里抛 400；userId 作为稳定键避免同值行跨页漂移
    const orderBy = buildOrderBy(
      query,
      USER_SORT_WHITELIST,
      [{ createTime: "desc" }, { userId: "desc" }],
      "userId",
    ) as Prisma.SysUserOrderByWithRelationInput[];

    const [rows, total] = await Promise.all([
      this.prisma.sysUser.findMany({
        where,
        select: USER_SELECT,
        orderBy,
        skip,
        take,
      }),
      this.prisma.sysUser.count({ where }),
    ]);

    // 扁平化 dept 字段 + 查询用户角色 ID 列表
    const userIds = rows.map((u) => u.userId);
    const roleMap =
      userIds.length > 0
        ? await this.getUserRoleIdsMap(userIds)
        : new Map<bigint, Array<{ roleId: string; roleName: string }>>();

    const enrichedRows = rows.map((user) => ({
      userId: user.userId,
      username: user.username,
      nickname: user.nickname,
      email: user.email,
      phoneNumber: user.phoneNumber,
      avatar: user.avatar,
      status: user.status,
      isAdmin: user.isAdmin,
      deptId: user.deptId,
      deptName: user.dept?.deptName ?? null,
      loginIp: user.loginIp,
      loginDate: user.loginDate,
      createTime: user.createTime,
      updateTime: user.updateTime,
      roleIds: roleMap.get(user.userId)?.map((r) => r.roleId) ?? [],
      roles: roleMap.get(user.userId) ?? [],
    }));

    return { rows: enrichedRows, total, pageNum, pageSize };
  }

  /** 角色简要信息 */
  private async getUserRoleIdsMap(
    userIds: bigint[],
  ): Promise<Map<bigint, Array<{ roleId: string; roleName: string }>>> {
    const userRoles = await this.prisma.sysUserRole.findMany({
      // 回显全部未删除角色（含停用）：编辑表单据此回填 roleIds，
      // 若只返回启用角色，保存时会把用户原有的停用角色关联静默删除。
      where: {
        userId: { in: userIds },
        role: NOT_DELETED_ROLE_FILTER,
      },
      select: {
        userId: true,
        role: { select: { roleId: true, roleName: true } },
      },
    });
    const map = new Map<bigint, Array<{ roleId: string; roleName: string }>>();
    for (const ur of userRoles) {
      const list = map.get(ur.userId) ?? [];
      list.push({
        roleId: String(ur.role.roleId),
        roleName: ur.role.roleName,
      });
      map.set(ur.userId, list);
    }
    return map;
  }

  /**
   * 创建用户
   *
   * @param data - 用户数据（包含明文密码）
   * @returns 创建的用户对象
   */
  async create(data: CreateUserDto, currentUser: CurrentUser) {
    const existing = await this.prisma.sysUser.findFirst({
      where: { username: data.username },
      select: { userId: true },
    });
    if (existing) {
      throw new ConflictException({ code: ERROR_CODES.USER_CONFLICT, message: "用户名已存在" });
    }

    await this.assertCanAssignRoles(currentUser, data.roleIds);
    await this.assertCanAssignDept(data.deptId, currentUser);

    const hashedPassword = await bcrypt.hash(data.password, BCRYPT_SALT_ROUNDS);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (data.deptId) {
          await this.lockDeptForWrite(tx, BigInt(data.deptId));
        }

        const user = await tx.sysUser.create({
          data: {
            username: data.username,
            nickname: data.nickname,
            password: hashedPassword,
            email: data.email,
            phoneNumber: data.phoneNumber,
            deptId: data.deptId ? BigInt(data.deptId) : undefined,
            status: data.status ?? 1,
            mustChangePassword: data.mustChangePassword ?? false,
          },
          select: USER_SELECT,
        });

        if (data.roleIds?.length) {
          await this.userRoleService.assignRoles(tx, user.userId, data.roleIds);
        }

        return user;
      });
    } catch (e: unknown) {
      handlePrismaError(e, {
        uniqueMessage: "用户名已存在",
        uniqueMessageFor: userUniqueMessage,
      });
    }
  }

  /**
   * 校验更新用户的授权边界
   *
   * 覆盖：超管保护、自我修改限制、目标用户角色层级、部门变更层级、
   * 部门数据范围与可授予角色。保持 update 主流程只负责取数与写库。
   */
  private async assertUpdateAllowed(
    id: bigint,
    data: UpdateUserDto,
    existing: { username: string; deptId: bigint | null; isAdmin: boolean },
    currentUser: CurrentUser,
  ) {
    this.assertNotManagingAdmin(existing, currentUser);

    if (!currentUser.isAdmin && id === BigInt(currentUser.id)) {
      if (data.status !== undefined || data.roleIds !== undefined) {
        throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "不能修改自己的状态或角色" });
      }
      if (data.deptId !== undefined) {
        throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "不能修改自己的部门" });
      }
    }

    // 状态变更、角色调整、用户名变更都属于敏感操作，
    // 不能作用于角色权限更高的用户（否则可改掉对方登录账号致其无法登录）
    if (
      data.status !== undefined ||
      data.roleIds !== undefined ||
      (data.username !== undefined && data.username !== existing.username)
    ) {
      await this.assertCanManageTargetRoles(id, currentUser);
    }

    // 部门变更（含置空）会递增 authVersion 并可能让目标用户失去全部数据可见性，
    // 必须同样受角色层级约束；置空仅允许超管操作。
    if (data.deptId !== undefined) {
      const currentDeptId =
        existing.deptId != null ? String(existing.deptId) : null;
      const nextDeptId = data.deptId === null ? null : String(data.deptId);
      if (nextDeptId !== currentDeptId) {
        if (nextDeptId === null && !currentUser.isAdmin) {
          throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "仅超级管理员可将用户部门置空" });
        }
        await this.assertCanManageTargetRoles(id, currentUser);
      }
    }

    // 目标部门必须在操作者的数据权限范围内
    await this.assertCanAssignDept(data.deptId, currentUser);
    await this.assertCanAssignRoles(currentUser, data.roleIds);
  }

  /**
   * 更新用户信息
   *
   * 密码由 resetPassword 单独处理（独立权限 system:user:reset）。
   *
   * @param id - 用户ID
   * @param data - 更新数据
   * @returns 更新后的用户对象
   */
  async update(id: bigint, data: UpdateUserDto, currentUser: CurrentUser) {
    if (data.status === 0 && id === BigInt(currentUser.id)) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "不能停用当前登录用户" });
    }

    const existing = await this.findUserInScopeOrThrow(id, currentUser);
    await this.assertUpdateAllowed(id, data, existing, currentUser);

    if (data.username && data.username !== existing.username) {
      const duplicate = await this.prisma.sysUser.findFirst({
        where: { username: data.username, userId: { not: id } },
        select: { userId: true },
      });
      if (duplicate) {
        throw new ConflictException({ code: ERROR_CODES.USER_CONFLICT, message: "用户名已存在" });
      }
    }

    // 显式提取允许更新的字段，防止批量赋值攻击
    const updateData = pickDefined(data, [
      "username",
      "nickname",
      "email",
      "phoneNumber",
      "status",
    ]) as Prisma.SysUserUpdateInput;

    const currentDeptId =
      existing.deptId != null ? String(existing.deptId) : null;
    const nextDeptId = data.deptId !== undefined ? data.deptId : currentDeptId;
    const deptChanged =
      data.deptId !== undefined && nextDeptId !== currentDeptId;

    if (data.deptId !== undefined)
      updateData.dept = data.deptId
        ? { connect: { deptId: BigInt(data.deptId) } }
        : { disconnect: true };
    // 与批量停用保持一致：停用用户时撤销 Refresh Token 并使旧 Token 失效
    if (data.status === 0) {
      updateData.refreshTokenHash = null;
      updateData.authVersion = { increment: 1 };
    }
    // 部门变更后旧 Access Token 中的 deptId 会继续生效，递增 authVersion 强制重新登录
    if (deptChanged) {
      updateData.authVersion = { increment: 1 };
    }

    let rolesChanged = false;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // 事务内重新锁定部门并复查状态，关闭「校验后部门被软删」的窗口
        if (data.deptId) {
          await this.lockDeptForWrite(tx, BigInt(data.deptId));
        }

        const user = await tx.sysUser.update({
          where: { userId: id },
          data: updateData,
          select: USER_SELECT,
        });

        if (data.roleIds !== undefined) {
          await this.userRoleService.assignRoles(tx, id, data.roleIds);
          rolesChanged = true;
        }

        return user;
      });

      // 缓存清除在事务提交之后执行
      const fields: UserCacheField[] = [];
      if (rolesChanged || data.deptId !== undefined) fields.push("permissions");
      if (data.status !== undefined || deptChanged) fields.push("status");
      if (fields.length > 0) {
        await this.rbacCache.invalidateFor({
          entity: "user",
          id,
          fields,
        });
      }

      return result;
    } catch (e: unknown) {
      handlePrismaError(e, {
        uniqueMessage: "用户名已存在",
        uniqueMessageFor: userUniqueMessage,
      });
    }
  }

  /**
   * 重置用户密码
   *
   * 独立于 update：控制器要求 system:user:reset 权限。
   * 重置后撤销 Refresh Token、递增 authVersion 并强制下次登录修改密码。
   *
   * @param id - 目标用户 ID
   * @param data - 新密码
   * @param currentUser - 当前登录用户
   */
  async resetPassword(
    id: bigint,
    data: ResetUserPasswordDto,
    currentUser: CurrentUser,
  ) {
    const existing = await this.findUserInScopeOrThrow(id, currentUser);

    this.assertNotManagingAdmin(existing, currentUser);

    if (id === BigInt(currentUser.id)) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "请通过修改密码接口修改自己的密码" });
    }

    await this.assertCanManageTargetRoles(id, currentUser);

    const password = await bcrypt.hash(data.password, BCRYPT_SALT_ROUNDS);

    try {
      await this.prisma.sysUser.update({
        where: { userId: id },
        data: {
          password,
          refreshTokenHash: null,
          mustChangePassword: true,
          authVersion: { increment: 1 },
        },
      });
    } catch (e: unknown) {
      // 并发删除时 update 会抛 P2025：显式映射为 404，避免落到通用错误
      handlePrismaError(e, { notFoundMessage: "用户不存在" });
    }

    await this.invalidateUserStatusCache(id);

    return { success: true };
  }

  /**
   * 删除用户（逻辑删除）
   *
   * 软删除的同时匿名化 PII（邮箱/手机号/头像/登录 IP/密码哈希等），
   * 并递增 authVersion、清空 Refresh Token，确保会话立即失效。
   * 软删除扩展自动保证 update 条件包含 deletedAt: null，
   * 防止对已删除记录重复操作。
   *
   * @param id - 用户ID
   * @returns 操作成功标识
   */
  async remove(id: bigint, currentUser: CurrentUser) {
    const user = await this.findUserInScopeOrThrow(id, currentUser);

    if (user.userId === BigInt(currentUser.id)) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "不能删除当前登录用户" });
    }
    if (user.isAdmin) {
      this.assertNotManagingAdmin(user, currentUser);
      throw new ConflictException({ code: ERROR_CODES.USER_CONFLICT, message: "超级管理员账号不允许删除" });
    }

    await this.assertCanManageTargetRoles(id, currentUser);

    await this.prisma.$transaction(async (tx) => {
      // 先锁用户行再删除角色关联：与 update 事务保持相同加锁顺序，
      // 避免「用户行 ↔ 用户角色表」交叉等待导致死锁。
      const updated = await tx.sysUser.updateMany({
        where: { userId: id },
        data: buildAnonymizedUserUpdate(id),
      });
      // 并发删除时软删除扩展会把 deletedAt: null 注入 where，命中 0 行
      if (updated.count === 0) {
        throw new NotFoundException({ code: ERROR_CODES.USER_NOT_FOUND, message: "用户不存在" });
      }
      await this.userRoleService.removeByUserIds(tx, [id]);
    });

    await this.invalidatePermissionCache(id);
    await this.invalidateUserStatusCache(id);

    return { success: true };
  }

  /**
   * 批量删除用户（逻辑删除）
   *
   * 复用单条删除的安全规则：禁止删除当前登录用户与超级管理员。
   * 任一所选用户不存在或不允许删除时整批拒绝，避免部分成功。
   * 与单条删除一致，逐行匿名化 PII（用户名需按行生成随机值，无法用
   * 一条 updateMany 完成）。
   */
  async batchRemove(dto: BatchRemoveUserDto, currentUser: CurrentUser) {
    const uniqueIds = [...new Set(dto.ids)];
    const bigintIds = uniqueIds.map((id) => BigInt(id));

    if (uniqueIds.includes(String(currentUser.id))) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "不能删除当前登录用户" });
    }

    const where: Prisma.SysUserWhereInput = {
      userId: { in: bigintIds },
    };
    if (!currentUser.isAdmin) {
      await this.applyDataScopeFilter(where, currentUser);
    }
    const users = await this.prisma.sysUser.findMany({
      where,
      select: { userId: true, isAdmin: true },
    });
    if (users.length !== uniqueIds.length) {
      throw new NotFoundException({ code: ERROR_CODES.USER_NOT_FOUND, message: "部分用户不存在" });
    }
    if (users.some((user) => user.isAdmin)) {
      throw new ConflictException({ code: ERROR_CODES.USER_CONFLICT, message: "超级管理员账号不允许删除" });
    }

    await this.assertCanManageTargetRolesMany(bigintIds, currentUser);

    const result = await this.prisma.$transaction(async (tx) => {
      // 与单条删除 / 更新事务保持相同的加锁顺序（用户行 → 角色关联）
      const now = new Date();
      let count = 0;
      for (const id of bigintIds) {
        const updated = await tx.sysUser.updateMany({
          where: { userId: id },
          data: buildAnonymizedUserUpdate(id, now),
        });
        if (updated.count === 0) {
          throw new NotFoundException({ code: ERROR_CODES.USER_NOT_FOUND, message: "部分用户不存在" });
        }
        count += updated.count;
      }
      await this.userRoleService.removeByUserIds(tx, bigintIds);
      return { count };
    });

    await this.rbacCache.invalidateFor({
      entity: "user",
      ids: uniqueIds,
      fields: ["permissions", "status"],
    });

    return { count: result.count };
  }

  /**
   * 批量启用/停用用户
   *
   * 停用会同时撤销 Refresh Token；当前登录用户不允许被停用。
   */
  async batchUpdateStatus(
    dto: BatchUpdateUserStatusDto,
    currentUser: CurrentUser,
  ) {
    const uniqueIds = [...new Set(dto.ids)];
    const bigintIds = uniqueIds.map((id) => BigInt(id));

    if (dto.status === 0 && uniqueIds.includes(String(currentUser.id))) {
      throw new BadRequestException({ code: ERROR_CODES.USER_BAD_REQUEST, message: "不能停用当前登录用户" });
    }

    const where: Prisma.SysUserWhereInput = {
      userId: { in: bigintIds },
    };
    if (!currentUser.isAdmin) {
      await this.applyDataScopeFilter(where, currentUser);
    }
    const users = await this.prisma.sysUser.findMany({
      where,
      select: { userId: true, isAdmin: true },
    });
    if (users.length !== uniqueIds.length) {
      throw new NotFoundException({ code: ERROR_CODES.USER_NOT_FOUND, message: "部分用户不存在或无权操作" });
    }
    if (users.some((user) => user.isAdmin && !currentUser.isAdmin)) {
      throw new ForbiddenException({ code: ERROR_CODES.USER_FORBIDDEN, message: "无权操作超级管理员账号" });
    }

    await this.assertCanManageTargetRolesMany(bigintIds, currentUser);

    const result = await this.prisma.sysUser.updateMany({
      // 与上面的授权检查共用同一谓词：并发删除或移出数据范围时不会越权更新
      where,
      data: {
        status: dto.status,
        ...(dto.status === 0
          ? { refreshTokenHash: null, authVersion: { increment: 1 } }
          : {}),
      },
    });
    // 检查与写入之间存在并发窗口：命中行数不足说明目标已变化，
    // 不能按「成功」返回，否则前端会显示已更新但实际未生效。
    if (result.count !== uniqueIds.length) {
      throw new NotFoundException({ code: ERROR_CODES.USER_NOT_FOUND, message: "部分用户不存在或无权操作" });
    }

    await this.rbacCache.invalidateFor({
      entity: "user",
      ids: uniqueIds,
      fields: ["status"],
    });

    return { count: result.count };
  }
}

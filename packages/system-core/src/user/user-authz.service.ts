/**
 * @file 用户授权服务
 *
 * 用户域唯一的授权入口，统一「数据范围 + 超管保护 + 角色层级」三类校验，
 * 并承载用户写操作的授权编排（可授予角色/部门、部门行锁、更新限制）。
 * 各入口各自实现会让拒绝口径漂移，出现只校验权限码、不校验操作目标的
 * 越权写操作。
 *
 * 数据范围来自 {@link resolveAndApplyDataScope}（按角色实时解析并缓存），
 * 角色层级以数据库中的用户角色关联为准，不信任 JWT 里的 roleIds。
 */

import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CacheHelper,
  findOrThrow,
  PrismaService,
  type CurrentUser,
} from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import {
  findUserRoleIdSet,
  findUserRoleLinks,
  hasHigherRole,
} from "../rbac/queries/role-membership-query";
import {
  isDeptInDataScope,
  resolveAndApplyDataScope,
} from "../rbac/data-scope-resolver";
import { USER_ACCESS_SELECT } from "./user-read-model";
import {
  getSelfUpdateForbiddenMessage,
  resolveDeptChange,
} from "./user-update-policy";
import type { UpdateUserDto } from "./dto/update-user.dto";

/** 访问控制所需的最小用户字段集合 */
export interface AccessibleUser {
  userId: bigint;
  username: string;
  isAdmin: boolean;
  status: number;
  deptId: bigint | null;
}

/**
 * 目标用户不可见时的统一文案
 *
 * 不区分「用户不存在」与「超出数据权限范围」，避免借错误信息枚举账号。
 */
const NOT_FOUND_MESSAGE = "用户不存在或无权操作";

@Injectable()
export class UserAuthzService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cacheHelper: CacheHelper,
  ) {}

  // ===================================================================
  // 目标用户可见性
  // ===================================================================

  /**
   * 按用户名查找当前操作者可以管理的用户
   *
   * 顺序很重要：先按用户名取目标并做超管保护，再做数据范围过滤。
   * 反过来的话，数据范围外的超管会先变成 404，而非超管操作超管的
   * 验收口径要求 403。普通目标超出数据范围仍返回 404，不暴露存在性。
   *
   * @param username - 目标用户名（精确匹配，与登录口径一致）
   * @param currentUser - 当前登录用户
   * @returns 目标用户的最小字段集合
   * @throws NotFoundException 用户不存在或不在数据权限范围内
   * @throws ForbiddenException 目标是超管或角色层级高于操作者
   */
  async findManageableUserByUsernameOrThrow(
    username: string,
    currentUser: CurrentUser,
  ): Promise<AccessibleUser> {
    const target = await this.prisma.sysUser.findFirst({
      where: { username },
      select: USER_ACCESS_SELECT,
    });
    if (!target) throw this.notFound();

    this.assertNotManagingAdmin(target, currentUser);
    await this.assertInDataScope(target.userId, currentUser);
    await this.assertCanManageTargetRoles(target.userId, currentUser);

    return target;
  }

  /**
   * 查找用户，不存在则抛出 NotFoundException
   *
   * 只投影权限判断需要的字段，避免把密码哈希等敏感列读进内存。
   *
   * @param id - 用户 ID
   * @returns 用户最小字段集合
   */
  async findUserOrThrow(id: bigint) {
    return findOrThrow(
      (args: Prisma.SysUserFindUniqueArgs) =>
        this.prisma.sysUser.findUnique(args),
      { userId: id },
      "用户",
      USER_ACCESS_SELECT,
    );
  }

  /**
   * 构造「主键 + 当前用户数据权限」的查询谓词
   *
   * 授权检查与事务内写入必须复用同一谓词：先检查再按主键写入会留下
   * TOCTOU 窗口（目标被并发移出数据范围后写入仍会执行）。updateMany
   * 在执行时对最新行版本重新求值，命中 0 行即可判定授权已失效。
   *
   * @param id - 用户 ID
   * @param currentUser - 当前登录用户
   * @returns 可直接用于 findFirst / updateMany 的 where 条件
   */
  async buildInScopeWhere(
    id: bigint,
    currentUser: CurrentUser,
  ): Promise<Prisma.SysUserWhereInput> {
    const where: Prisma.SysUserWhereInput = { userId: id };
    if (!currentUser.isAdmin) {
      await this.applyDataScopeFilter(where, currentUser);
    }
    return where;
  }

  /**
   * 按数据权限范围查找用户，不存在或无权访问时抛出 NotFoundException
   *
   * 超管不受数据权限限制，直接按主键查询；普通用户先注入 data scope 条件，
   * 避免通过直接拼 ID 绕过列表权限修改其他部门数据。
   *
   * @param id - 用户 ID
   * @param currentUser - 当前登录用户
   * @returns 用户最小字段集合
   */
  async findUserInScopeOrThrow(id: bigint, currentUser: CurrentUser) {
    if (currentUser.isAdmin) {
      return this.findUserOrThrow(id);
    }

    const where = await this.buildInScopeWhere(id, currentUser);
    const user = await this.prisma.sysUser.findFirst({
      where,
      select: USER_ACCESS_SELECT,
    });
    if (!user) throw this.notFound();
    return user;
  }

  /**
   * 向 where 条件注入当前用户的数据权限过滤
   *
   * @param where - 待注入的 Prisma 查询条件（原地修改）
   * @param currentUser - 当前登录用户
   */
  async applyDataScopeFilter(
    where: Prisma.SysUserWhereInput,
    currentUser: CurrentUser,
  ): Promise<void> {
    await resolveAndApplyDataScope(
      where,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
  }

  /**
   * 校验目标用户在操作者的数据权限范围内
   *
   * @param targetUserId - 目标用户 ID
   * @param currentUser - 当前登录用户
   * @throws NotFoundException 目标超出数据范围
   */
  async assertInDataScope(
    targetUserId: bigint,
    currentUser: CurrentUser,
  ): Promise<void> {
    if (currentUser.isAdmin) return;

    const where: Prisma.SysUserWhereInput = { userId: targetUserId };
    await this.applyDataScopeFilter(where, currentUser);
    const visible = await this.prisma.sysUser.findFirst({
      where,
      select: { userId: true },
    });
    if (!visible) throw this.notFound();
  }

  /**
   * 校验普通用户不能操作超级管理员账号
   *
   * @param target - 目标用户（至少包含 isAdmin）
   * @param currentUser - 当前登录用户
   */
  assertNotManagingAdmin(
    target: { isAdmin: boolean },
    currentUser: CurrentUser,
  ): void {
    if (target.isAdmin && !currentUser.isAdmin) {
      throw new ForbiddenException({
        code: ERROR_CODES.USER_FORBIDDEN,
        message: "无权操作超级管理员账号",
      });
    }
  }

  // ===================================================================
  // 角色层级
  // ===================================================================

  /**
   * 校验操作者是否有权管理目标用户
   *
   * 密码重置、停用、解除锁定等敏感操作不能作用于拥有操作者未持有
   * 角色的用户，避免同部门低权限账号接管高权限账号。
   *
   * @param targetUserId - 目标用户 ID
   * @param currentUser - 当前登录用户
   * @param client - 查询客户端；事务内复查必须传入 tx，避免向连接池再借连接
   */
  async assertCanManageTargetRoles(
    targetUserId: bigint,
    currentUser: CurrentUser,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    if (currentUser.isAdmin) return;

    const [operatorRoles, targetRoles] = await Promise.all([
      findUserRoleIdSet(client, BigInt(currentUser.id)),
      findUserRoleIdSet(client, targetUserId),
    ]);
    if (hasHigherRole(operatorRoles, targetRoles)) {
      throw new ForbiddenException({
        code: ERROR_CODES.USER_FORBIDDEN,
        message: "无权操作角色权限高于自己的用户",
      });
    }
  }

  /**
   * 批量校验多个目标用户的角色层级
   *
   * 一次查询目标角色，避免批量接口逐个查库；任一目标拥有操作者
   * 未持有的角色即整批拒绝。
   *
   * @param targetUserIds - 目标用户 ID 列表
   * @param currentUser - 当前登录用户
   * @param client - 查询客户端；事务内复查必须传入 tx，避免向连接池再借连接
   */
  async assertCanManageTargetRolesMany(
    targetUserIds: bigint[],
    currentUser: CurrentUser,
    client: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<void> {
    if (currentUser.isAdmin || targetUserIds.length === 0) return;

    const [operatorRoles, targetRoles] = await Promise.all([
      findUserRoleIdSet(client, BigInt(currentUser.id)),
      findUserRoleLinks(client, targetUserIds),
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
      if (hasHigherRole(operatorRoles, targetRoleIds)) {
        throw new ForbiddenException({
          code: ERROR_CODES.USER_FORBIDDEN,
          message: "无权操作角色权限高于自己的用户",
        });
      }
    }
  }

  // ===================================================================
  // 可授予边界与写事务
  // ===================================================================

  /**
   * 校验普通用户只能授予自己已拥有的角色
   *
   * 以数据库中的角色关联为准，避免 JWT 中 roleIds 过期导致越权授予。
   *
   * @param currentUser - 当前登录用户
   * @param roleIds - 本次要授予的角色 ID
   */
  async assertCanAssignRoles(
    currentUser: CurrentUser,
    roleIds: string[] | undefined,
  ): Promise<void> {
    if (currentUser.isAdmin || !roleIds?.length) return;

    const allowed = await findUserRoleIdSet(
      this.prisma,
      BigInt(currentUser.id),
    );
    const illegal = roleIds.some((id) => !allowed.has(String(BigInt(id))));
    if (illegal) {
      throw new ForbiddenException({
        code: ERROR_CODES.USER_FORBIDDEN,
        message: "不能授予自己未拥有的角色",
      });
    }
  }

  /**
   * 校验目标部门是否在操作者的数据权限范围内
   *
   * @param deptId - 目标部门 ID（空表示不挂部门）
   * @param currentUser - 当前登录用户
   */
  async assertCanAssignDept(
    deptId: string | null | undefined,
    currentUser: CurrentUser,
  ): Promise<void> {
    if (!deptId) return;
    const targetDeptId = BigInt(deptId);

    // 软删除扩展会自动过滤已删除部门；停用部门同样不允许挂载，
    // 否则用户会挂在「幽灵部门」上，数据范围解析出现异常。
    const dept = await this.prisma.sysDept.findUnique({
      where: { deptId: targetDeptId },
      select: { status: true },
    });
    if (!dept) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "部门不存在",
      });
    }
    if (dept.status !== 1) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "部门已停用",
      });
    }

    const allowed = await isDeptInDataScope(
      targetDeptId,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
    if (!allowed) {
      throw new ForbiddenException({
        code: ERROR_CODES.USER_FORBIDDEN,
        message: "无权将用户分配到该部门",
      });
    }
  }

  /**
   * 在写事务内锁定目标部门并复查未删除/启用
   *
   * 与部门删除的 `FOR UPDATE` 串行化：若删除先提交，本查询在等待后
   * 重新按最新行版本过滤，会因 `deleted_at` 非空而返回 0 行；
   * 若本事务先执行，删除侧的 `FOR UPDATE` 会等待用户写入完成，
   * 再复查用户数并拒绝删除。
   *
   * @param tx - Prisma 事务客户端
   * @param deptId - 目标部门 ID
   */
  async lockDeptForWrite(
    tx: Prisma.TransactionClient,
    deptId: bigint,
  ): Promise<void> {
    const rows = await tx.$queryRaw<Array<{ dept_id: bigint }>>`
      SELECT dept_id
      FROM sys_dept
      WHERE dept_id = ${deptId}
        AND deleted_at IS NULL
        AND status = 1
      FOR SHARE
    `;
    if (rows.length === 0) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "部门不存在或已停用",
      });
    }
  }

  /**
   * 校验更新用户的授权边界
   *
   * 覆盖：超管保护、自我修改限制、目标用户角色层级（所有字段统一校验）、
   * 部门置空限制、部门数据范围与可授予角色。保持 update 主流程只负责取数与写库。
   *
   * @param id - 目标用户 ID
   * @param data - 更新 DTO
   * @param existing - 目标用户当前状态
   * @param currentUser - 当前登录用户
   */
  async assertUpdateAllowed(
    id: bigint,
    data: UpdateUserDto,
    existing: { username: string; deptId: bigint | null; isAdmin: boolean },
    currentUser: CurrentUser,
  ): Promise<void> {
    this.assertNotManagingAdmin(existing, currentUser);

    const selfMessage = getSelfUpdateForbiddenMessage(id, currentUser, data);
    if (selfMessage) {
      throw new ForbiddenException({
        code: ERROR_CODES.USER_FORBIDDEN,
        message: selfMessage,
      });
    }

    // 任何字段的更新都要求操作者能管理目标用户的角色层级：
    // 不仅状态、角色、用户名，邮箱/手机号/昵称等资料字段同样不能
    // 作用于角色权限更高的用户（例如为后续邮箱找回密码流程预留的
    // 联系方式一旦被低权用户篡改，即可演变为账号接管）。
    // 采用无条件校验而非字段白名单，避免 DTO 新增字段时再次漏检。
    await this.assertCanManageTargetRoles(id, currentUser);

    // 部门变更（含置空）会递增 authVersion 并可能让目标用户失去全部数据可见性；
    // 角色层级已在上方统一校验，这里只保留置空仅限超管的限制。
    if (data.deptId !== undefined) {
      const { nextDeptId, deptChanged } = resolveDeptChange(
        existing.deptId,
        data.deptId,
      );
      if (deptChanged && nextDeptId === null && !currentUser.isAdmin) {
        throw new ForbiddenException({
          code: ERROR_CODES.USER_FORBIDDEN,
          message: "仅超级管理员可将用户部门置空",
        });
      }
    }

    // 目标部门必须在操作者的数据权限范围内
    await this.assertCanAssignDept(data.deptId, currentUser);
    await this.assertCanAssignRoles(currentUser, data.roleIds);
  }

  /** 构造统一的 404 异常 */
  private notFound(): NotFoundException {
    return new NotFoundException({
      code: ERROR_CODES.USER_NOT_FOUND,
      message: NOT_FOUND_MESSAGE,
    });
  }
}

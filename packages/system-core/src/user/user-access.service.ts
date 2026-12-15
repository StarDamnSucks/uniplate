/**
 * @file 用户访问控制服务
 *
 * 统一用户域「数据范围 + 超管保护 + 角色层级」三类校验，供用户管理与
 * 认证（如解除登录锁定）等入口复用。各入口各自实现会让拒绝口径漂移，
 * 出现只校验权限码、不校验操作目标的越权写操作。
 */

import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CacheHelper,
  PrismaService,
  type CurrentUser,
} from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { resolveAndApplyDataScope } from "../rbac/data-scope-resolver";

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

/** 访问控制查询只取判定所需字段，避免把密码哈希等敏感列带出 */
const ACCESSIBLE_USER_SELECT = {
  userId: true,
  username: true,
  isAdmin: true,
  status: true,
  deptId: true,
} as const;

/**
 * 用户访问控制服务
 *
 * 数据范围来自 {@link resolveAndApplyDataScope}（按角色实时解析并缓存），
 * 角色层级以数据库中的用户角色关联为准，不信任 JWT 里的 roleIds。
 */
@Injectable()
export class UserAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cacheHelper: CacheHelper,
  ) {}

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
      select: ACCESSIBLE_USER_SELECT,
    });
    if (!target) throw this.notFound();

    this.assertNotManagingAdmin(target, currentUser);
    await this.assertInDataScope(target.userId, currentUser);
    await this.assertCanManageTargetRoles(target.userId, currentUser);

    return target;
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
    await resolveAndApplyDataScope(
      where,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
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

  /**
   * 校验操作者是否有权管理目标用户
   *
   * 密码重置、停用、解除锁定等敏感操作不能作用于拥有操作者未持有
   * 角色的用户，避免同部门低权限账号接管高权限账号。
   *
   * @param targetUserId - 目标用户 ID
   * @param currentUser - 当前登录用户
   */
  async assertCanManageTargetRoles(
    targetUserId: bigint,
    currentUser: CurrentUser,
  ): Promise<void> {
    if (currentUser.isAdmin) return;

    const [operatorRoles, targetRoles] = await Promise.all([
      this.getUserRoleIds(BigInt(currentUser.id)),
      this.getUserRoleIds(targetUserId),
    ]);
    const hasHigherRole = [...targetRoles].some(
      (roleId) => !operatorRoles.has(roleId),
    );
    if (hasHigherRole) {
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
   */
  async assertCanManageTargetRolesMany(
    targetUserIds: bigint[],
    currentUser: CurrentUser,
  ): Promise<void> {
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
        throw new ForbiddenException({
          code: ERROR_CODES.USER_FORBIDDEN,
          message: "无权操作角色权限高于自己的用户",
        });
      }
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

  /** 构造统一的 404 异常 */
  private notFound(): NotFoundException {
    return new NotFoundException({
      code: ERROR_CODES.USER_NOT_FOUND,
      message: NOT_FOUND_MESSAGE,
    });
  }
}

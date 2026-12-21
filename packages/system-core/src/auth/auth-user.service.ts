/**
 * @file 认证用户服务
 *
 * 负责认证流程中的用户查询、凭据更新与账号数据导出。
 * 将用户持久化操作从 AuthService 剥离，使其专注于编排。
 *
 * 职责：
 * - 登录流程：按用户名查找（含密码和状态）
 * - 刷新流程：按用户ID查找（含 refreshTokenHash）
 * - 信息查询：查询用户角色、权限等完整信息
 * - 凭据维护：修改密码、自助注销、个人数据导出
 */

import { Injectable, UnauthorizedException, Logger } from "@nestjs/common";
import { PrismaService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { findUserRoleIds } from "../rbac/queries/role-membership-query";
import { ACTIVE_ROLE_FILTER } from "../rbac/relation-filters";
import { UserRoleService } from "../user/user-role.service";
import { buildAnonymizedUserUpdate } from "../user/user-anonymization";
import type { CurrentUserResponseDto } from "./dto/auth-response.dto";
import { AccountDataExportDto } from "./dto/account-data-export.dto";

/**
 * 个人数据导出中每类记录的最大条数
 *
 * 日志表可能积累多年数据，一次性全量导出会打爆内存；导出文件附带的
 * notice 会说明这是有上限的摘要，完整审计数据仍需通过日志保留策略处理。
 */
const EXPORT_ROW_LIMIT = 5000;

/**
 * 认证用户服务
 *
 * 承担认证域的用户持久化：查询、凭据更新、自助注销与数据导出。
 * 不包含令牌签发、安全校验等业务逻辑。
 */
@Injectable()
export class AuthUserService {
  private readonly logger = new Logger(AuthUserService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly userRole: UserRoleService,
  ) {}

  /**
   * 根据用户名查找用户（登录流程）
   *
   * 仅查询登录流程所需的字段，减少数据传输量。
   * 软删除中间件自动过滤已删除记录。
   *
   * @param username - 用户名
   * @returns 用户对象（含密码和 refreshTokenHash），不存在返回 null
   */
  async findByUsername(username: string) {
    return this.prisma.sysUser.findFirst({
      where: { username },
      select: {
        userId: true,
        username: true,
        password: true,
        nickname: true,
        status: true,
        isAdmin: true,
        deptId: true,
        refreshTokenHash: true,
        mustChangePassword: true,
        authVersion: true,
      },
    });
  }

  /**
   * 根据用户ID查找用户（刷新流程）
   *
   * 仅查询刷新流程所需的字段，减少数据传输量。
   * 软删除中间件自动过滤已删除记录。
   *
   * @param id - 用户ID（字符串或数字）
   * @returns 用户对象（含 refreshTokenHash），不存在返回 null
   */
  async findById(id: number | string) {
    return this.prisma.sysUser.findFirst({
      where: { userId: BigInt(id) },
      select: {
        userId: true,
        username: true,
        nickname: true,
        isAdmin: true,
        deptId: true,
        status: true,
        refreshTokenHash: true,
        mustChangePassword: true,
        authVersion: true,
      },
    });
  }

  /**
   * 查询用户凭据字段（改密、自助注销使用）
   *
   * @param id - 用户ID
   * @returns 密码哈希、状态与是否超管；不存在返回 null
   */
  async findCredentialById(id: bigint) {
    return this.prisma.sysUser.findFirst({
      where: { userId: id },
      select: { password: true, status: true, isAdmin: true },
    });
  }

  /**
   * 更新密码并撤销全部会话
   *
   * 清除强制改密标记与 Refresh Token 哈希，并递增 authVersion，
   * 使已签发的 Access Token 立即失效。
   *
   * @param id - 用户ID
   * @param password - 已哈希的新密码
   */
  async updatePassword(id: bigint, password: string): Promise<void> {
    await this.prisma.sysUser.update({
      where: { userId: id },
      data: {
        password,
        mustChangePassword: false,
        refreshTokenHash: null,
        authVersion: { increment: 1 },
      },
    });
  }

  /**
   * 透明升级密码哈希（登录成功后）
   *
   * 以「用户 ID + 旧哈希」为条件更新，避免并发登录或改密时用旧密码的
   * 哈希覆盖刚写入的新值；不递增 authVersion，对现有会话无影响。
   *
   * @param id - 用户 ID
   * @param oldHash - 刚校验通过的旧哈希
   * @param newHash - 新的 Argon2id 哈希
   * @returns true 表示完成替换；false 表示哈希已被其他请求更新
   */
  async upgradePasswordHash(
    id: bigint,
    oldHash: string,
    newHash: string,
  ): Promise<boolean> {
    const result = await this.prisma.sysUser.updateMany({
      where: { userId: id, password: oldHash },
      data: { password: newHash },
    });
    return result.count > 0;
  }

  /**
   * 自助注销：匿名化账号并删除角色关联
   *
   * 事务内先锁用户行再删角色关联，与用户域删除保持相同加锁顺序，
   * 避免「用户行 ↔ 用户角色表」交叉等待。
   *
   * @param id - 用户ID
   * @returns true 表示完成；false 表示用户已不存在（并发注销）
   */
  async deleteSelfAccount(id: bigint): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.sysUser.updateMany({
        where: { userId: id },
        data: buildAnonymizedUserUpdate(id),
      });
      if (updated.count === 0) return false;
      await this.userRole.removeByUserIds(tx, [id]);
      return true;
    });
  }

  /**
   * 登录成功后记录最近登录 IP 与时间
   */
  async updateLoginInfo(userId: bigint, ip?: string): Promise<void> {
    await this.prisma.sysUser.update({
      where: { userId },
      data: {
        loginIp: (ip ?? "").slice(0, 128),
        loginDate: new Date(),
      },
    });
  }

  /**
   * 获取用户关联的角色 ID 列表
   *
   * 查询用户-角色关联表，返回该用户的所有角色 ID。
   * 用于 login/refresh 流程中构建 UserInfo 对象。
   *
   * @param userId - 用户ID（BigInt）
   * @returns 角色 ID 数组（字符串形式，避免 BigInt 精度丢失）
   */
  async getUserRoleIds(userId: bigint): Promise<string[]> {
    // 只统计启用且未删除的角色，停用角色不参与鉴权
    const roleIds = await findUserRoleIds(this.prisma, userId, "active");
    return roleIds.map((roleId) => String(roleId));
  }

  /**
   * 获取当前用户信息
   *
   * 根据用户 ID 查询完整的用户信息，包括角色和权限。
   * 管理员用户返回通配权限 ["*:*:*"]。
   *
   * @param userId - 用户 ID
   * @returns 用户信息（含角色和权限列表）
   * @throws UnauthorizedException 用户不存在时抛出
   */
  async getCurrentUser(
    userId: number | string,
  ): Promise<CurrentUserResponseDto> {
    const user = await this.prisma.sysUser.findFirst({
      where: { userId: BigInt(userId) },
      select: {
        userId: true,
        username: true,
        nickname: true,
        email: true,
        avatar: true,
        isAdmin: true,
        status: true,
        deptId: true,
        mustChangePassword: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHORIZED, message: "用户不存在" });
    }

    // 查询用户角色（仅启用且未删除的角色）
    const roleIds = await findUserRoleIds(
      this.prisma,
      BigInt(userId),
      "active",
    );

    // 查询角色信息（roles 保留 roleKey 以兼容现有调用方，roleNames 用于界面展示）
    let roles: string[] = [];
    let roleNames: string[] = [];
    if (roleIds.length > 0) {
      const roleRecords = await this.prisma.sysRole.findMany({
        where: { roleId: { in: roleIds }, status: 1 },
        select: { roleKey: true, roleName: true },
      });
      roles = roleRecords.map((r) => r.roleKey);
      roleNames = roleRecords.map((r) => r.roleName);
    }

    // 查询权限：如果是管理员，返回通配权限
    let permissions: string[] = [];
    if (user.isAdmin) {
      permissions = ["*:*:*"];
    } else if (roleIds.length > 0) {
      const roleMenus = await this.prisma.sysRoleMenu.findMany({
        where: { roleId: { in: roleIds } },
        select: { menuId: true },
      });
      const menuIds = roleMenus.map((rm) => rm.menuId);
      if (menuIds.length > 0) {
        const menus = await this.prisma.sysMenu.findMany({
          where: { menuId: { in: menuIds }, status: 1 },
          select: { permission: true },
        });
        permissions = menus
          .map((m) => m.permission)
          .filter((p): p is string => !!p);
      }
    }

    return {
      id: String(user.userId),
      username: user.username,
      nickname: user.nickname,
      isAdmin: user.isAdmin,
      email: user.email || "",
      avatar: user.avatar || "",
      roles,
      roleNames,
      permissions,
      mustChangePassword: user.mustChangePassword,
    };
  }

  /**
   * 导出当前用户的个人数据
   *
   * 汇总账号资料、角色、登录记录与操作记录（含归档表），供用户行使
   * 数据访问/可携带权。只查询当前登录用户自己的数据；密码哈希、
   * Refresh Token 等认证凭据永不导出。
   *
   * @param id - 当前用户 ID
   * @returns 结构化导出数据
   */
  async exportAccountData(id: bigint): Promise<AccountDataExportDto> {
    const user = await this.prisma.sysUser.findFirst({
      where: { userId: id },
      select: {
        userId: true,
        username: true,
        nickname: true,
        email: true,
        phoneNumber: true,
        avatar: true,
        status: true,
        deptId: true,
        loginIp: true,
        loginDate: true,
        createTime: true,
        updateTime: true,
        remark: true,
      },
    });
    if (!user) {
      throw new UnauthorizedException({
        code: ERROR_CODES.UNAUTHORIZED,
        message: "用户不存在",
      });
    }

    const [
      userRoles,
      dept,
      loginOnline,
      loginArchived,
      operationOnline,
      operationArchived,
    ] = await Promise.all([
      this.prisma.sysUserRole.findMany({
        where: { userId: id, role: ACTIVE_ROLE_FILTER },
        select: {
          role: { select: { roleId: true, roleKey: true, roleName: true } },
        },
      }),
      user.deptId
        ? this.prisma.sysDept.findFirst({
            where: { deptId: user.deptId },
            select: { deptId: true, deptName: true },
          })
        : Promise.resolve(null),
      this.prisma.sysLoginInfo.findMany({
        where: { username: user.username },
        orderBy: { loginTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          loginTime: true,
          ipAddress: true,
          loginLocation: true,
          browser: true,
          operationSystem: true,
          status: true,
          msg: true,
        },
      }),
      this.prisma.sysLoginInfoArchive.findMany({
        where: { username: user.username },
        orderBy: { loginTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          loginTime: true,
          ipAddress: true,
          loginLocation: true,
          browser: true,
          operationSystem: true,
          status: true,
          msg: true,
        },
      }),
      this.prisma.sysOperationLog.findMany({
        where: { userId: id },
        orderBy: { operationTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          operationTime: true,
          requestModule: true,
          requestUrl: true,
          operatorIp: true,
          status: true,
          costTime: true,
        },
      }),
      this.prisma.sysOperationLogArchive.findMany({
        where: { userId: id },
        orderBy: { operationTime: "desc" },
        take: EXPORT_ROW_LIMIT,
        select: {
          operationTime: true,
          requestModule: true,
          requestUrl: true,
          operatorIp: true,
          status: true,
          costTime: true,
        },
      }),
    ]);

    const loginHistory = [
      ...loginOnline.map((row) => ({ ...row, archived: false })),
      ...loginArchived.map((row) => ({ ...row, archived: true })),
    ]
      .sort((a, b) => b.loginTime.getTime() - a.loginTime.getTime())
      .slice(0, EXPORT_ROW_LIMIT)
      .map((row) => ({
        loginTime: row.loginTime.toISOString(),
        ipAddress: row.ipAddress,
        loginLocation: row.loginLocation,
        browser: row.browser,
        operationSystem: row.operationSystem,
        status: row.status,
        msg: row.msg,
        archived: row.archived,
      }));

    const operationHistory = [
      ...operationOnline.map((row) => ({ ...row, archived: false })),
      ...operationArchived.map((row) => ({ ...row, archived: true })),
    ]
      .sort((a, b) => b.operationTime.getTime() - a.operationTime.getTime())
      .slice(0, EXPORT_ROW_LIMIT)
      .map((row) => ({
        operationTime: row.operationTime.toISOString(),
        requestModule: row.requestModule,
        requestUrl: row.requestUrl,
        operatorIp: row.operatorIp,
        status: row.status,
        costTime: row.costTime,
        archived: row.archived,
      }));

    return {
      exportedAt: new Date().toISOString(),
      formatVersion: 1,
      account: {
        id: String(user.userId),
        username: user.username,
        nickname: user.nickname,
        email: user.email ?? "",
        phoneNumber: user.phoneNumber ?? "",
        avatar: user.avatar ?? "",
        status: user.status,
        deptId: user.deptId === null ? null : String(user.deptId),
        deptName: dept?.deptName ?? null,
        loginIp: user.loginIp ?? "",
        loginDate: user.loginDate?.toISOString() ?? null,
        createTime: user.createTime.toISOString(),
        updateTime: user.updateTime.toISOString(),
        remark: user.remark ?? null,
      },
      roles: userRoles.map(({ role }) => ({
        id: String(role.roleId),
        key: role.roleKey,
        name: role.roleName,
      })),
      loginHistory,
      operationHistory,
      notice:
        "本文件仅包含当前账号可自助访问的数据：账号资料、角色关联、登录记录与操作记录" +
        `（每类最多 ${EXPORT_ROW_LIMIT} 条，含已归档记录）。` +
        "密码哈希、刷新令牌等认证凭据不会导出。" +
        "安全审计日志按系统日志保留策略保存；注销账号后账号资料会被匿名化，角色关联会被删除。",
    };
  }
}

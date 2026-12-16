/**
 * @file 认证用户查询服务
 *
 * 负责登录/刷新流程中的用户查询和当前用户信息组装。
 * 将用户查询逻辑从 AuthService 剥离，使其专注于编排。
 *
 * 职责：
 * - 登录流程：按用户名查找（含密码和状态）
 * - 刷新流程：按用户ID查找（含 refreshTokenHash）
 * - 信息查询：查询用户角色、权限等完整信息
 */

import { Injectable, UnauthorizedException, Logger } from "@nestjs/common";
import { PrismaService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { ACTIVE_ROLE_FILTER } from "../rbac/relation-filters";
import type { CurrentUserResponseDto } from "./dto/auth-response.dto";

/**
 * 认证用户查询服务
 *
 * 纯查询操作，不含令牌签发、安全校验等业务逻辑。
 */
@Injectable()
export class AuthUserService {
  private readonly logger = new Logger(AuthUserService.name);

  constructor(private readonly prisma: PrismaService) {}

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
    const userRoles = await this.prisma.sysUserRole.findMany({
      // 只统计启用且未删除的角色，停用角色不参与鉴权
      where: { userId, role: ACTIVE_ROLE_FILTER },
      select: { roleId: true },
    });
    return userRoles.map((ur: { roleId: bigint }) => String(ur.roleId));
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
    const userRoles = await this.prisma.sysUserRole.findMany({
      where: { userId: BigInt(userId), role: ACTIVE_ROLE_FILTER },
      select: { roleId: true },
    });
    const roleIds = userRoles.map((ur) => ur.roleId);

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
}

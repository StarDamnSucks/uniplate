/**
 * @file 用户查询服务
 *
 * 只负责读路径：用户列表查询（条件筛选 + 数据权限过滤）、
 * 列表角色回显与读模型映射。写操作见 {@link UserWriteService}，
 * 授权判定见 {@link UserAuthzService}。
 */

import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  buildOrderBy,
  CacheHelper,
  getPaginationArgs,
  PrismaService,
} from "@uniplate/server-core";
import type { CurrentUser } from "@uniplate/server-core";
import { resolveAndApplyDataScope } from "../rbac/data-scope-resolver";
import { NOT_DELETED_ROLE_FILTER } from "../rbac/relation-filters";
import { buildUserFilters, USER_SORT_WHITELIST } from "./dto/user-filter";
import { ListUserDto } from "./dto/list-user.dto";
import type { UserRoleBriefResponseDto } from "./dto/user-response.dto";
import { USER_SELECT, toUserListItem } from "./user-read-model";

@Injectable()
export class UserQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cacheHelper: CacheHelper,
  ) {}

  /**
   * 查询用户列表
   *
   * 支持按关键字（用户名/昵称模糊）、状态（精确）、邮箱（模糊）筛选，
   * 并根据当前用户角色的数据权限范围自动过滤结果。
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
    await resolveAndApplyDataScope(
      where,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );

    const { skip, take, pageNum, pageSize } = getPaginationArgs(query);

    // 白名单外排序字段在这里抛 400；userId 作为稳定键避免同值行跨页漂移
    const orderBy = buildOrderBy(
      query,
      USER_SORT_WHITELIST,
      [{ createTime: "desc" }, { userId: "desc" }],
      "userId",
    ) as Prisma.SysUserOrderByWithRelationInput[];

    const [users, total] = await Promise.all([
      this.prisma.sysUser.findMany({
        where,
        select: USER_SELECT,
        orderBy,
        skip,
        take,
      }),
      this.prisma.sysUser.count({ where }),
    ]);

    // 查询用户角色列表，再交给统一映射函数扁平化 dept
    const userIds = users.map((u) => u.userId);
    const roleMap =
      userIds.length > 0
        ? await this.getUserRoleIdsMap(userIds)
        : new Map<bigint, UserRoleBriefResponseDto[]>();

    return {
      rows: users.map((user) =>
        toUserListItem(user, roleMap.get(user.userId) ?? []),
      ),
      total,
      pageNum,
      pageSize,
    };
  }

  /**
   * 批量查询用户的角色简要信息
   *
   * @param userIds - 目标用户 ID
   * @returns userId → 角色简要信息
   */
  private async getUserRoleIdsMap(
    userIds: bigint[],
  ): Promise<Map<bigint, UserRoleBriefResponseDto[]>> {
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
    const map = new Map<bigint, UserRoleBriefResponseDto[]>();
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
}

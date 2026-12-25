/**
 * @file 用户写服务
 *
 * 负责用户域的写用例：创建、更新、重置密码、删除与批量操作。
 * 授权判定统一委托 {@link UserAuthzService}，本服务只做编排、
 * 事务写入与提交后的缓存失效。
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  handlePrismaError,
  PasswordHasherService,
  PrismaService,
} from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { RbacCacheService } from "../rbac/rbac-cache.service";
import type { CurrentUser } from "@uniplate/server-core";
import { UserRoleService } from "./user-role.service";
import { UserAuthzService } from "./user-authz.service";
import { CreateUserDto } from "./dto/create-user.dto";
import { UpdateUserDto } from "./dto/update-user.dto";
import { ResetUserPasswordDto } from "./dto/reset-user-password.dto";
import { BatchRemoveUserDto } from "./dto/batch-remove-user.dto";
import { BatchUpdateUserStatusDto } from "./dto/batch-update-user-status.dto";
import { USER_SELECT, maskUserPii } from "./user-read-model";
import {
  buildUserUpdatePlan,
  resolveUserCacheFields,
} from "./user-update-policy";
import { buildAnonymizedUserUpdate } from "./user-anonymization";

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

@Injectable()
export class UserWriteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbacCache: RbacCacheService,
    private readonly userRoleService: UserRoleService,
    private readonly authz: UserAuthzService,
    private readonly passwordHasher: PasswordHasherService,
  ) {}

  /**
   * 创建用户
   *
   * @param data - 用户数据（包含明文密码）
   * @param currentUser - 当前登录用户
   * @returns 创建的用户对象
   */
  async create(data: CreateUserDto, currentUser: CurrentUser) {
    const existing = await this.prisma.sysUser.findFirst({
      where: { username: data.username },
      select: { userId: true },
    });
    if (existing) {
      throw new ConflictException({
        code: ERROR_CODES.USER_CONFLICT,
        message: "用户名已存在",
      });
    }

    await this.authz.assertCanAssignRoles(currentUser, data.roleIds);
    await this.authz.assertCanAssignDept(data.deptId, currentUser);

    const hashedPassword = await this.passwordHasher.hash(data.password);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (data.deptId) {
          await this.authz.lockDeptForWrite(tx, BigInt(data.deptId));
        }

        const user = await tx.sysUser.create({
          data: {
            username: data.username,
            nickname: data.nickname,
            password: hashedPassword,
            ...(data.email !== undefined ? { email: data.email } : {}),
            ...(data.phoneNumber !== undefined
              ? { phoneNumber: data.phoneNumber }
              : {}),
            ...(data.deptId ? { deptId: BigInt(data.deptId) } : {}),
            status: data.status ?? 1,
            mustChangePassword: data.mustChangePassword ?? false,
          },
          select: USER_SELECT,
        });

        if (data.roleIds?.length) {
          await this.userRoleService.assignRoles(tx, user.userId, data.roleIds);
        }

        // 响应与列表口径一致：PII 只下发掩码值
        return maskUserPii(user);
      });
    } catch (e: unknown) {
      handlePrismaError(e, {
        uniqueMessage: "用户名已存在",
        uniqueMessageFor: userUniqueMessage,
      });
    }
  }

  /**
   * 更新用户信息
   *
   * 密码由 resetPassword 单独处理（独立权限 system:user:reset）。
   *
   * @param id - 用户ID
   * @param data - 更新数据
   * @param currentUser - 当前登录用户
   * @returns 更新后的用户对象
   */
  async update(id: bigint, data: UpdateUserDto, currentUser: CurrentUser) {
    if (data.status === 0 && id === BigInt(currentUser.id)) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "不能停用当前登录用户",
      });
    }

    const existing = await this.authz.findUserInScopeOrThrow(id, currentUser);
    await this.authz.assertUpdateAllowed(id, data, existing, currentUser);

    if (data.username && data.username !== existing.username) {
      const duplicate = await this.prisma.sysUser.findFirst({
        where: { username: data.username, userId: { not: id } },
        select: { userId: true },
      });
      if (duplicate) {
        throw new ConflictException({
          code: ERROR_CODES.USER_CONFLICT,
          message: "用户名已存在",
        });
      }
    }

    const plan = buildUserUpdatePlan(data, existing.deptId);
    // 复用与前置检查相同的主键 + 数据范围谓词：检查通过后目标被并发
    // 移出数据范围或删除时，事务内的 updateMany 会命中 0 行。
    const scopedWhere = await this.authz.buildInScopeWhere(id, currentUser);
    let rolesChanged = false;

    try {
      const result = await this.prisma.$transaction(async (tx) => {
        // 事务内重新锁定部门并复查状态，关闭「校验后部门被软删」的窗口
        if (data.deptId) {
          await this.authz.lockDeptForWrite(tx, BigInt(data.deptId));
        }

        const updated = await tx.sysUser.updateMany({
          where: scopedWhere,
          data: plan.updateData,
        });
        if (updated.count === 0) {
          throw new NotFoundException({
            code: ERROR_CODES.USER_NOT_FOUND,
            message: "用户不存在或无权操作",
          });
        }

        // 目标行已被本事务锁定：此时复查角色层级，关闭「检查通过后
        // 目标被并发提升角色」的窗口（角色变更事务都会先写用户行）。
        await this.authz.assertCanManageTargetRoles(id, currentUser, tx);

        if (data.roleIds !== undefined) {
          await this.userRoleService.assignRoles(tx, id, data.roleIds);
          rolesChanged = true;
        }

        const user = await tx.sysUser.findFirst({
          where: { userId: id },
          select: USER_SELECT,
        });
        if (!user) {
          throw new NotFoundException({
            code: ERROR_CODES.USER_NOT_FOUND,
            message: "用户不存在或无权操作",
          });
        }
        // 响应与列表口径一致：PII 只下发掩码值
        return maskUserPii(user);
      });

      // 缓存清除在事务提交之后执行
      const fields = resolveUserCacheFields({
        rolesChanged,
        deptTouched: data.deptId !== undefined,
        statusTouched: data.status !== undefined,
        deptChanged: plan.deptChanged,
      });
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
    const existing = await this.authz.findUserInScopeOrThrow(id, currentUser);

    this.authz.assertNotManagingAdmin(existing, currentUser);

    if (id === BigInt(currentUser.id)) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "请通过修改密码接口修改自己的密码",
      });
    }

    await this.authz.assertCanManageTargetRoles(id, currentUser);

    const password = await this.passwordHasher.hash(data.password);
    // 与前置检查共用同一谓词：事务内按「主键 + 数据范围」写入，
    // 检查后被移出范围或并发删除时命中 0 行，不能静默成功。
    const scopedWhere = await this.authz.buildInScopeWhere(id, currentUser);

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.sysUser.updateMany({
        where: scopedWhere,
        data: {
          password,
          refreshTokenHash: null,
          mustChangePassword: true,
          authVersion: { increment: 1 },
        },
      });
      if (updated.count === 0) {
        throw new NotFoundException({
          code: ERROR_CODES.USER_NOT_FOUND,
          message: "用户不存在或无权操作",
        });
      }

      // 目标行已被本事务锁定：复查角色层级，关闭检查后被并发提升角色的窗口。
      await this.authz.assertCanManageTargetRoles(id, currentUser, tx);
    });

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
   * @param currentUser - 当前登录用户
   * @returns 操作成功标识
   */
  async remove(id: bigint, currentUser: CurrentUser) {
    const user = await this.authz.findUserInScopeOrThrow(id, currentUser);

    if (user.userId === BigInt(currentUser.id)) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "不能删除当前登录用户",
      });
    }
    if (user.isAdmin) {
      this.authz.assertNotManagingAdmin(user, currentUser);
      throw new ConflictException({
        code: ERROR_CODES.USER_CONFLICT,
        message: "超级管理员账号不允许删除",
      });
    }

    await this.authz.assertCanManageTargetRoles(id, currentUser);

    // 与前置检查共用同一谓词：事务内按「主键 + 数据范围」写入，
    // 检查后被移出数据范围或并发删除时命中 0 行，不能静默成功。
    const scopedWhere = await this.authz.buildInScopeWhere(id, currentUser);

    await this.prisma.$transaction(async (tx) => {
      // 先锁用户行再删除角色关联：与 update 事务保持相同加锁顺序，
      // 避免「用户行 ↔ 用户角色表」交叉等待导致死锁。
      const updated = await tx.sysUser.updateMany({
        where: scopedWhere,
        data: buildAnonymizedUserUpdate(id),
      });
      // 并发删除时软删除扩展会把 deletedAt: null 注入 where，命中 0 行
      if (updated.count === 0) {
        throw new NotFoundException({
          code: ERROR_CODES.USER_NOT_FOUND,
          message: "用户不存在或无权操作",
        });
      }
      // 目标行已被本事务锁定：复查角色层级，关闭检查后被并发提升角色的窗口。
      await this.authz.assertCanManageTargetRoles(id, currentUser, tx);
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
   *
   * @param dto - 批量删除参数
   * @param currentUser - 当前登录用户
   * @returns 删除行数
   */
  async batchRemove(dto: BatchRemoveUserDto, currentUser: CurrentUser) {
    const uniqueIds = [...new Set(dto.ids)];
    const bigintIds = uniqueIds.map((id) => BigInt(id));

    if (uniqueIds.includes(String(currentUser.id))) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "不能删除当前登录用户",
      });
    }

    const where: Prisma.SysUserWhereInput = {
      userId: { in: bigintIds },
    };
    if (!currentUser.isAdmin) {
      await this.authz.applyDataScopeFilter(where, currentUser);
    }
    const users = await this.prisma.sysUser.findMany({
      where,
      select: { userId: true, isAdmin: true },
    });
    if (users.length !== uniqueIds.length) {
      throw new NotFoundException({
        code: ERROR_CODES.USER_NOT_FOUND,
        message: "部分用户不存在",
      });
    }
    if (users.some((user) => user.isAdmin)) {
      throw new ConflictException({
        code: ERROR_CODES.USER_CONFLICT,
        message: "超级管理员账号不允许删除",
      });
    }

    await this.authz.assertCanManageTargetRolesMany(bigintIds, currentUser);

    // 满批量最多执行 100 次 updateMany 加关联删除，Prisma 默认 5s 事务超时
    // 在高负载下会抛 P2028；与 statement_timeout（30s）/ pool_timeout（10s）
    // 对齐，超时仍由全局过滤器映射为明确的并发冲突错误。
    const result = await this.prisma.$transaction(
      async (tx) => {
        // 事务内、写入前重跑角色层级校验：前置检查通过后目标可能被并发
        // 追加更高角色，复用 tx 查询避免向连接池再借连接并整批拒绝。
        await this.authz.assertCanManageTargetRolesMany(
          bigintIds,
          currentUser,
          tx,
        );
        // 与单条删除 / 更新事务保持相同的加锁顺序（用户行 → 角色关联）
        const now = new Date();
        let count = 0;
        for (const id of bigintIds) {
          const updated = await tx.sysUser.updateMany({
            // 复用前置读检查的谓词（含数据范围）：检查与写入之间目标被
            // 移出范围或并发删除时命中 0 行，不能静默成功
            where: { ...where, userId: id },
            data: buildAnonymizedUserUpdate(id, now),
          });
          count += updated.count;
        }
        // 任一目标未命中说明数据范围或存在性已变化：整批回滚，
        // 不能把部分成功当成功返回
        if (count !== bigintIds.length) {
          throw new NotFoundException({
            code: ERROR_CODES.USER_NOT_FOUND,
            message: "部分用户不存在或无权操作",
          });
        }
        await this.userRoleService.removeByUserIds(tx, bigintIds);
        return { count };
      },
      { timeout: 30_000, maxWait: 10_000 },
    );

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
   *
   * @param dto - 批量状态参数
   * @param currentUser - 当前登录用户
   * @returns 更新行数
   */
  async batchUpdateStatus(
    dto: BatchUpdateUserStatusDto,
    currentUser: CurrentUser,
  ) {
    const uniqueIds = [...new Set(dto.ids)];
    const bigintIds = uniqueIds.map((id) => BigInt(id));

    if (dto.status === 0 && uniqueIds.includes(String(currentUser.id))) {
      throw new BadRequestException({
        code: ERROR_CODES.USER_BAD_REQUEST,
        message: "不能停用当前登录用户",
      });
    }

    const where: Prisma.SysUserWhereInput = {
      userId: { in: bigintIds },
    };
    if (!currentUser.isAdmin) {
      await this.authz.applyDataScopeFilter(where, currentUser);
    }
    const users = await this.prisma.sysUser.findMany({
      where,
      select: { userId: true, isAdmin: true },
    });
    if (users.length !== uniqueIds.length) {
      throw new NotFoundException({
        code: ERROR_CODES.USER_NOT_FOUND,
        message: "部分用户不存在或无权操作",
      });
    }
    if (users.some((user) => user.isAdmin && !currentUser.isAdmin)) {
      throw new ForbiddenException({
        code: ERROR_CODES.USER_FORBIDDEN,
        message: "无权操作超级管理员账号",
      });
    }

    await this.authz.assertCanManageTargetRolesMany(bigintIds, currentUser);

    // 写入与命中校验放在同一事务内：并发删除或数据范围变化时，
    // 若部分行已更新而命中数不足，抛出异常即可整体回滚，
    // 不会出现「客户端收到失败、数据库却已部分生效」的状态。
    const result = await this.prisma.$transaction(
      async (tx) => {
        // 事务内、写入前重跑角色层级校验：前置检查通过后目标可能被并发
        // 追加更高角色，复用 tx 查询避免向连接池再借连接并整批拒绝。
        await this.authz.assertCanManageTargetRolesMany(
          bigintIds,
          currentUser,
          tx,
        );
        const updated = await tx.sysUser.updateMany({
          // 与上面的授权检查共用同一谓词：并发删除或移出数据范围时不会越权更新
          where,
          data: {
            status: dto.status,
            ...(dto.status === 0
              ? { refreshTokenHash: null, authVersion: { increment: 1 } }
              : {}),
          },
        });
        // 命中行数不足说明目标已变化，不能按「成功」返回，
        // 否则前端会显示已更新但实际未生效。
        if (updated.count !== uniqueIds.length) {
          throw new NotFoundException({
            code: ERROR_CODES.USER_NOT_FOUND,
            message: "部分用户不存在或无权操作",
          });
        }
        return updated;
      },
      // 显式设置事务参数：批量更新可能被并发事务的行锁阻塞，
      // 默认 timeout 5s 在锁等待场景下偏紧；与 statement_timeout（30s）/
      // pool_timeout（10s）对齐，避免落入 Prisma 默认值抛出 P2028。
      { timeout: 30_000, maxWait: 10_000 },
    );

    await this.rbacCache.invalidateFor({
      entity: "user",
      ids: uniqueIds,
      fields: ["status"],
    });

    return { count: result.count };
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
}

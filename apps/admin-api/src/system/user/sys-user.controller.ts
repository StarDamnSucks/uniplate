/**
 * @file 用户管理控制器
 *
 * 提供用户管理的 HTTP 接口：
 * - GET    /sys-users      获取用户列表（支持按用户名/状态/邮箱筛选）
 * - POST   /sys-users      创建用户
 * - PATCH  /sys-users/:id  更新用户
 * - DELETE /sys-users/:id  删除用户（逻辑删除）
 *
 * 所有接口均需通过权限校验（@RequirePermissions）
 */

import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Req,
} from "@nestjs/common";
import { ParseBigIntPipe, getClientIp } from "@uniplate/server-core";
import {
  ApiTags,
  ApiParam,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiCreatedResponse,
} from "@nestjs/swagger";
import { SysUserService } from "@uniplate/system-core";
import { UserDetailResponseDto } from "@uniplate/system-core";
import { UserListResponseDto } from "@uniplate/system-core";
import { CreateUserDto } from "@uniplate/system-core";
import { UpdateUserDto } from "@uniplate/system-core";
import { ResetUserPasswordDto } from "@uniplate/system-core";
import { ListUserDto } from "@uniplate/system-core";
import { BatchRemoveUserDto } from "@uniplate/system-core";
import { BatchUpdateUserStatusDto } from "@uniplate/system-core";
import { SensitiveFieldQueryDto } from "@uniplate/system-core";
import { SensitiveFieldsResponseDto } from "@uniplate/system-core";
import { RequirePermissions } from "@uniplate/system-core";
import { BizLog, Idempotent } from "@uniplate/server-core";
import { CountResponseDto, SuccessResponseDto } from "@uniplate/server-core";
import type { AuthenticatedRequest } from "@uniplate/server-core";
import { Throttle } from "@nestjs/throttler";

@ApiTags("用户管理")
@ApiBearerAuth()
@Controller("sys-users")
export class SysUserController {
  constructor(private readonly sysUserService: SysUserService) {}

  /**
   * 获取用户列表
   *
   * 支持按关键字（用户名/昵称）、状态、邮箱进行模糊查询，
   * 并根据当前用户角色的数据权限范围过滤结果
   *
   * @param query - 查询参数（username, status, email）
   * @param req - 请求对象，包含当前登录用户信息
   * @returns 用户列表
   */
  @Get()
  @RequirePermissions("system:user:list")
  @ApiOperation({ summary: "获取用户列表" })
  @ApiOkResponse({ type: UserListResponseDto })
  async list(@Query() query: ListUserDto, @Req() req: AuthenticatedRequest) {
    return this.sysUserService.list(query, req.user!);
  }

  /**
   * 查看用户敏感字段
   *
   * 列表只下发掩码值；本接口在数据权限范围内读取目标用户，
   * 由服务端写入审计后才返回完整手机号/邮箱/登录 IP。
   *
   * @param id - 用户 ID
   * @param query - 可选的字段名
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Get(":id/sensitive")
  @Throttle({ default: { limit: 60, ttl: 60000 } }) // 查看敏感字段限流：每分钟60次
  @RequirePermissions("system:user:list")
  @ApiOperation({ summary: "查看用户敏感字段" })
  @ApiOkResponse({ type: SensitiveFieldsResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async revealSensitive(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Query() query: SensitiveFieldQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysUserService.revealSensitiveFields(
      id,
      query.field,
      req.user!,
      {
        method: req.method,
        url: req.originalUrl,
        ip: getClientIp(req),
      },
    );
  }

  /**
   * 创建用户
   *
   * 密码会由 Argon2id 自动哈希处理（旧 bcrypt 哈希登录后透明升级）
   *
   * @param dto - 创建用户 DTO（用户名、昵称、密码等）
   * @returns 创建的用户对象
   */
  @Post()
  @Idempotent()
  @Throttle({ default: { limit: 10, ttl: 60000 } }) // M7: 创建用户限流：每分钟10次
  @BizLog({ businessType: 1, module: "用户管理" })
  @RequirePermissions("system:user:add")
  @ApiOperation({ summary: "创建用户" })
  @ApiCreatedResponse({ type: UserDetailResponseDto })
  async create(
    @Body() dto: CreateUserDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysUserService.create(dto, req.user!);
  }

  /**
   * 批量启用/停用用户
   *
   * 停用会同时撤销 Refresh Token；当前登录用户不允许被停用。
   */
  @Patch("batch/status")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "用户管理" })
  @RequirePermissions("system:user:edit")
  @ApiOperation({ summary: "批量更新用户状态" })
  @ApiOkResponse({ type: CountResponseDto })
  async batchUpdateStatus(
    @Body() dto: BatchUpdateUserStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysUserService.batchUpdateStatus(dto, req.user!);
  }

  /**
   * 重置用户密码
   *
   * 与更新用户分离，单独要求 system:user:reset 权限：
   * 仅有 user:edit 的角色不能借此接管他人账号。
   */
  @Patch(":id/password")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 2, module: "用户管理" })
  @RequirePermissions("system:user:reset")
  @ApiOperation({ summary: "重置用户密码" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async resetPassword(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: ResetUserPasswordDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysUserService.resetPassword(id, dto, req.user!);
  }

  /**
   * 更新用户信息
   *
   * 密码不在本接口处理：必须使用 PATCH /sys-users/:id/password
   * （单独要求 system:user:reset）。
   *
   * @param id - 用户 ID
   * @param dto - 更新数据
   * @param req - 请求对象，包含当前登录用户信息
   * @returns 更新后的用户对象
   */
  @Patch(":id")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // M7: 更新用户限流：每分钟30次
  @BizLog({ businessType: 2, module: "用户管理" })
  @RequirePermissions("system:user:edit")
  @ApiOperation({ summary: "更新用户" })
  @ApiOkResponse({ type: UserDetailResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async update(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Body() dto: UpdateUserDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysUserService.update(id, dto, req.user!);
  }

  /**
   * 批量删除用户（逻辑删除）
   *
   * 任一所选用户不存在、为当前登录用户或超级管理员时整批拒绝。
   */
  @Delete("batch")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "用户管理" })
  @RequirePermissions("system:user:remove")
  @ApiOperation({ summary: "批量删除用户" })
  @ApiOkResponse({ type: CountResponseDto })
  async batchRemove(
    @Body() dto: BatchRemoveUserDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysUserService.batchRemove(dto, req.user!);
  }

  /**
   * 删除用户（逻辑删除）
   *
   * 将用户的 deleted 字段标记为 true，不实际删除数据
   *
   * @param id - 用户 ID
   * @param req - 请求对象，包含当前登录用户信息
   * @returns 删除结果
   */
  @Delete(":id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "用户管理" })
  @RequirePermissions("system:user:remove")
  @ApiOperation({ summary: "删除用户" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async remove(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    // C1: 传递当前用户ID用于自我删除防护（守卫已保证用户存在）
    return this.sysUserService.remove(id, req.user!);
  }
}

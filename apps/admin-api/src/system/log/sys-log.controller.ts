/**
 * @file 日志管理控制器
 *
 * 提供日志管理的 HTTP 接口：
 * - GET    /sys-logs/operations      获取操作日志列表
 * - GET    /sys-logs/operations/:id  获取操作日志详情
 * - DELETE /sys-logs/operations/:id  删除操作日志
 * - GET    /sys-logs/logins          获取登录日志列表
 * - DELETE /sys-logs/logins/:id      删除登录日志
 * - POST   /sys-logs/sensitive-access 记录敏感信息查看审计
 */

import {
  Controller,
  Get,
  Delete,
  Post,
  Body,
  Param,
  Query,
  Req,
  HttpCode,
} from "@nestjs/common";
import { ParseBigIntPipe } from "@uniplate/server-core";
import type { AuthenticatedRequest } from "@uniplate/server-core";
import {
  ApiTags,
  ApiParam,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { SysLogService } from "@uniplate/system-core";
import {
  CleanLogQueryDto,
  LoginLogListResponseDto,
  OperationLogListResponseDto,
  OperationLogResponseDto,
  SensitiveAccessDto,
} from "@uniplate/system-core";
import { ListOperationLogDto } from "@uniplate/system-core";
import { ListLoginLogDto } from "@uniplate/system-core";
import {
  RequireAnyPermissions,
  RequirePermissions,
} from "@uniplate/system-core";
import { BizLog } from "@uniplate/server-core";
import {
  CountResponseDto,
  SuccessResponseDto,
} from "@uniplate/server-core";

@ApiTags("日志管理")
@ApiBearerAuth()
@Controller("sys-logs")
export class SysLogController {
  constructor(private readonly sysLogService: SysLogService) {}

  /**
   * 获取操作日志列表
   *
   * 支持按用户名、状态、业务类型筛选
   *
   * @param query - 查询参数
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Get("operations")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 日志查询限流：每分钟30次
  @RequirePermissions("monitor:operlog:list")
  @ApiOperation({ summary: "获取操作日志列表" })
  @ApiOkResponse({ type: OperationLogListResponseDto })
  async getOperationLogs(
    @Query() query: ListOperationLogDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.getOperationLogs(query, req.user!);
  }

  /**
   * 获取操作日志详情
   *
   * @param id - 日志 ID
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Get("operations/:id")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @RequirePermissions("monitor:operlog:list")
  @ApiOperation({ summary: "获取操作日志详情" })
  @ApiOkResponse({ type: OperationLogResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async getOperationLog(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.getOperationLog(id, req.user!);
  }

  /**
   * 批量清理操作日志
   *
   * 清理指定日期之前的操作日志（物理删除）
   *
   * @param query - 清理参数
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Delete("operations/batch")
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 批量清理限流：每分钟5次
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:operlog:remove")
  @ApiOperation({ summary: "批量清理操作日志" })
  @ApiOkResponse({ type: CountResponseDto })
  async batchDeleteOperationLogs(
    @Query() query: CleanLogQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.batchDeleteOperationLogs(
      query.beforeDate,
      req.user!,
    );
  }

  /**
   * 删除操作日志（物理删除）
   *
   * @param id - 日志 ID
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Delete("operations/:id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:operlog:remove")
  @ApiOperation({ summary: "删除操作日志" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async deleteOperationLog(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.deleteOperationLog(id, req.user!);
  }

  /**
   * 获取登录日志列表
   *
   * 支持按用户名、状态筛选
   *
   * @param query - 查询参数
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Get("logins")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 日志查询限流：每分钟30次
  @RequirePermissions("monitor:logininfor:list")
  @ApiOperation({ summary: "获取登录日志列表" })
  @ApiOkResponse({ type: LoginLogListResponseDto })
  async getLoginLogs(
    @Query() query: ListLoginLogDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.getLoginLogs(query, req.user!);
  }

  /**
   * 批量清理登录日志
   *
   * 清理指定日期之前的登录日志（物理删除）
   *
   * @param query - 清理参数
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Delete("logins/batch")
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 批量清理限流：每分钟5次
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:logininfor:remove")
  @ApiOperation({ summary: "批量清理登录日志" })
  @ApiOkResponse({ type: CountResponseDto })
  async batchDeleteLoginLogs(
    @Query() query: CleanLogQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.batchDeleteLoginLogs(
      query.beforeDate,
      req.user!,
    );
  }

  /**
   * 删除登录日志（物理删除）
   *
   * @param id - 日志 ID
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Delete("logins/:id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:logininfor:remove")
  @ApiOperation({ summary: "删除登录日志" })
  @ApiOkResponse({ type: SuccessResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async deleteLoginLog(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.deleteLoginLog(id, req.user!);
  }

  /**
   * 记录敏感信息查看审计
   *
   * 前端展开手机号、邮箱、IP 等敏感字段前调用；请求体只包含场景、
   * 字段名与目标记录主键，明文值不会上传。审计日志由 @BizLog 统一写入。
   */
  @Post("sensitive-access")
  @Throttle({ default: { limit: 60, ttl: 60000 } }) // 查看操作限流：每分钟60次
  @HttpCode(200)
  @BizLog({ businessType: 9, module: "敏感信息查看" })
  @RequireAnyPermissions(
    "system:user:list",
    "system:dept:list",
    "monitor:logininfor:list",
  )
  @ApiOperation({ summary: "记录敏感信息查看审计" })
  @ApiOkResponse({ type: SuccessResponseDto })
  async recordSensitiveAccess(@Body() _dto: SensitiveAccessDto) {
    return { success: true };
  }
}

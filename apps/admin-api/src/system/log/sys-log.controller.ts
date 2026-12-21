/**
 * @file 日志管理控制器
 *
 * 提供日志管理的 HTTP 接口：
 * - GET    /sys-logs/operations      获取操作日志列表
 * - GET    /sys-logs/operations/:id  获取操作日志详情
 * - DELETE /sys-logs/operations/:id  删除操作日志
 * - DELETE /sys-logs/operations/batch 提交操作日志批量清理后台任务（202）
 * - GET    /sys-logs/logins          获取登录日志列表
 * - DELETE /sys-logs/logins/:id      删除登录日志
 * - DELETE /sys-logs/logins/batch    提交登录日志批量清理后台任务（202）
 * - GET    /sys-logs/cleanup-tasks/:taskId 查询日志批量清理任务进度
 * - GET    /sys-logs/logins/:id/sensitive 查看登录日志敏感字段（服务端审计）
 */

import {
  Controller,
  Get,
  Delete,
  Param,
  Query,
  Req,
  HttpCode,
} from "@nestjs/common";
import { ParseBigIntPipe, getClientIp } from "@uniplate/server-core";
import type { AuthenticatedRequest } from "@uniplate/server-core";
import {
  ApiTags,
  ApiParam,
  ApiOperation,
  ApiBearerAuth,
  ApiOkResponse,
  ApiResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { SysLogService } from "@uniplate/system-core";
import {
  CleanLogQueryDto,
  LoginLogListResponseDto,
  LogCleanupTaskAcceptedDto,
  LogCleanupTaskResponseDto,
  OperationLogListResponseDto,
  OperationLogResponseDto,
  SensitiveFieldQueryDto,
  SensitiveFieldsResponseDto,
} from "@uniplate/system-core";
import { ListOperationLogDto } from "@uniplate/system-core";
import { ListLoginLogDto } from "@uniplate/system-core";
import {
  RequireAnyPermissions,
  RequirePermissions,
} from "@uniplate/system-core";
import { BizLog } from "@uniplate/server-core";
import { SuccessResponseDto } from "@uniplate/server-core";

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
   * 提交后台任务后立即返回 202 与任务 ID；归档与删除在后台分批完成，
   * 通过 GET /sys-logs/cleanup-tasks/:taskId 查询进度。
   *
   * @param query - 清理参数
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Delete("operations/batch")
  @HttpCode(202)
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 批量清理限流：每分钟5次
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:operlog:remove")
  @ApiOperation({ summary: "批量清理操作日志" })
  @ApiResponse({
    status: 202,
    description: "批量清理任务已受理，后台异步执行",
    type: LogCleanupTaskAcceptedDto,
  })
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
   * 提交后台任务后立即返回 202 与任务 ID；归档与删除在后台分批完成。
   *
   * @param query - 清理参数
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Delete("logins/batch")
  @HttpCode(202)
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 批量清理限流：每分钟5次
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:logininfor:remove")
  @ApiOperation({ summary: "批量清理登录日志" })
  @ApiResponse({
    status: 202,
    description: "批量清理任务已受理，后台异步执行",
    type: LogCleanupTaskAcceptedDto,
  })
  async batchDeleteLoginLogs(
    @Query() query: CleanLogQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.batchDeleteLoginLogs(query.beforeDate, req.user!);
  }

  /**
   * 查询日志批量清理任务状态
   *
   * 仅发起人本人或管理员可见；任务不存在、已过期或无权查看统一返回 404。
   *
   * @param taskId - 任务 ID
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Get("cleanup-tasks/:taskId")
  @Throttle({ default: { limit: 120, ttl: 60000 } }) // 轮询查询限流：每分钟120次
  @RequireAnyPermissions("monitor:operlog:remove", "monitor:logininfor:remove")
  @ApiOperation({ summary: "查询日志批量清理任务状态" })
  @ApiOkResponse({ type: LogCleanupTaskResponseDto })
  @ApiParam({ name: "taskId", type: String, description: "后台清理任务 ID" })
  async getCleanupTask(
    @Param("taskId") taskId: string,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.getCleanupTask(taskId, req.user!);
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
   * 查看登录日志的敏感字段
   *
   * 登录日志列表只下发掩码 IP；本接口在数据权限范围内读取目标日志，
   * 由服务端写入审计后才返回完整 IP。
   *
   * @param id - 登录日志 ID
   * @param query - 可选的字段名
   * @param req - 请求对象，包含当前登录用户信息
   */
  @Get("logins/:id/sensitive")
  @Throttle({ default: { limit: 60, ttl: 60000 } }) // 查看敏感字段限流：每分钟60次
  @RequirePermissions("monitor:logininfor:list")
  @ApiOperation({ summary: "查看登录日志敏感字段" })
  @ApiOkResponse({ type: SensitiveFieldsResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async revealLoginLogSensitive(
    @Param("id", ParseBigIntPipe) id: bigint,
    @Query() query: SensitiveFieldQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.sysLogService.revealLoginLogSensitiveFields(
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
}

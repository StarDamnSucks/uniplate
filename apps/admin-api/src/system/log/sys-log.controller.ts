/**
 * @file 日志管理控制器
 *
 * 提供日志管理的 HTTP 接口：
 * - GET    /sys-logs/operations      获取操作日志列表
 * - GET    /sys-logs/operations/:id  获取操作日志详情
 * - DELETE /sys-logs/operations/:id  删除操作日志
 * - GET    /sys-logs/logins          获取登录日志列表
 * - DELETE /sys-logs/logins/:id      删除登录日志
 */

import { Controller, Get, Delete, Param, Query } from "@nestjs/common";
import { ParseBigIntPipe } from "@uniplate/server-core";
import {
  ApiTags,
  ApiParam,
  ApiOperation,
  ApiQuery,
  ApiBearerAuth,
  ApiOkResponse,
} from "@nestjs/swagger";
import { Throttle } from "@nestjs/throttler";
import { SysLogService } from "@uniplate/system-core";
import {
  LoginLogListResponseDto,
  LoginLogResponseDto,
  OperationLogListResponseDto,
  OperationLogResponseDto,
} from "@uniplate/system-core";
import { ListOperationLogDto } from "@uniplate/system-core";
import { ListLoginLogDto } from "@uniplate/system-core";
import { RequirePermissions } from "@uniplate/system-core";
import { BizLog } from "@uniplate/server-core";
import { CountResponseDto } from "@uniplate/server-core";

@ApiTags("日志管理")
@ApiBearerAuth()
@Controller("sys-logs")
export class SysLogController {
  constructor(private readonly sysLogService: SysLogService) {}

  /**
   * 获取操作日志列表
   *
   * 支持按用户名、状态、业务类型筛选
   */
  @Get("operations")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 日志查询限流：每分钟30次
  @RequirePermissions("monitor:operlog:list")
  @ApiOperation({ summary: "获取操作日志列表" })
  @ApiOkResponse({ type: OperationLogListResponseDto })
  async getOperationLogs(@Query() query: ListOperationLogDto) {
    return this.sysLogService.getOperationLogs(query);
  }

  /**
   * 获取操作日志详情
   */
  @Get("operations/:id")
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  @RequirePermissions("monitor:operlog:list")
  @ApiOperation({ summary: "获取操作日志详情" })
  @ApiOkResponse({ type: OperationLogResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async getOperationLog(@Param("id", ParseBigIntPipe) id: bigint) {
    return this.sysLogService.getOperationLog(id);
  }

  /**
   * 批量清理操作日志
   *
   * 清理指定日期之前的操作日志（物理删除）
   */
  @Delete("operations/batch")
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 批量清理限流：每分钟5次
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:operlog:remove")
  @ApiOperation({ summary: "批量清理操作日志" })
  @ApiOkResponse({ type: CountResponseDto })
  @ApiQuery({
    name: "beforeDate",
    description:
      "清理此时间之前的日志，必须为带时区的完整 ISO 时间（如 2026-01-01T00:00:00+08:00），且至少保留 7 天",
    required: true,
  })
  async batchDeleteOperationLogs(@Query("beforeDate") beforeDate: string) {
    return this.sysLogService.batchDeleteOperationLogs(beforeDate);
  }

  /** 删除操作日志（物理删除） */
  @Delete("operations/:id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:operlog:remove")
  @ApiOperation({ summary: "删除操作日志" })
  @ApiOkResponse({ type: OperationLogResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async deleteOperationLog(@Param("id", ParseBigIntPipe) id: bigint) {
    return this.sysLogService.deleteOperationLog(id);
  }

  /**
   * 获取登录日志列表
   *
   * 支持按用户名、状态筛选
   */
  @Get("logins")
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 日志查询限流：每分钟30次
  @RequirePermissions("monitor:logininfor:list")
  @ApiOperation({ summary: "获取登录日志列表" })
  @ApiOkResponse({ type: LoginLogListResponseDto })
  async getLoginLogs(@Query() query: ListLoginLogDto) {
    return this.sysLogService.getLoginLogs(query);
  }

  /**
   * 批量清理登录日志
   *
   * 清理指定日期之前的登录日志（物理删除）
   */
  @Delete("logins/batch")
  @Throttle({ default: { limit: 5, ttl: 60000 } }) // 批量清理限流：每分钟5次
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:logininfor:remove")
  @ApiOperation({ summary: "批量清理登录日志" })
  @ApiOkResponse({ type: CountResponseDto })
  @ApiQuery({
    name: "beforeDate",
    description:
      "清理此时间之前的日志，必须为带时区的完整 ISO 时间（如 2026-01-01T00:00:00+08:00），且至少保留 7 天",
    required: true,
  })
  async batchDeleteLoginLogs(@Query("beforeDate") beforeDate: string) {
    return this.sysLogService.batchDeleteLoginLogs(beforeDate);
  }

  /** 删除登录日志（物理删除） */
  @Delete("logins/:id")
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @BizLog({ businessType: 3, module: "日志管理" })
  @RequirePermissions("monitor:logininfor:remove")
  @ApiOperation({ summary: "删除登录日志" })
  @ApiOkResponse({ type: LoginLogResponseDto })
  @ApiParam({ name: "id", type: String, description: "主键 ID" })
  async deleteLoginLog(@Param("id", ParseBigIntPipe) id: bigint) {
    return this.sysLogService.deleteLoginLog(id);
  }
}

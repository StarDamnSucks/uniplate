/**
 * @file 日志响应 DTO
 *
 * 描述操作日志、登录日志列表以及删除接口的响应结构。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { LOG_STATUS_VALUES } from "@uniplate/contracts";
import { PaginationResponseDto } from "@uniplate/server-core";

/** 操作日志摘要响应（列表） */
export class OperationLogSummaryDto {
  /** 日志 ID */
  @ApiProperty({ description: "日志 ID", example: "1" })
  operationId!: string;

  /** 业务类型 */
  @ApiProperty({ description: "业务类型", example: 1 })
  businessType!: number;

  /** 请求方法编码 */
  @ApiProperty({ description: "请求方法编码", example: 1 })
  requestMethod!: number;

  /** 请求模块 */
  @ApiProperty({ description: "请求模块", example: "用户管理" })
  requestModule!: string;

  /** 请求地址 */
  @ApiProperty({ description: "请求地址", example: "/sys-users" })
  requestUrl!: string;

  /** 调用方法 */
  @ApiProperty({ description: "调用方法", example: "create" })
  calledMethod!: string;

  /** 操作员类型 */
  @ApiProperty({ description: "操作员类型", example: 1 })
  operatorType!: number;

  /** 用户 ID */
  @ApiPropertyOptional({ description: "用户 ID", type: String, nullable: true })
  userId?: string | null;

  /** 用户名 */
  @ApiPropertyOptional({ description: "用户名", type: String, nullable: true })
  username?: string | null;

  /** 操作 IP */
  @ApiProperty({ description: "操作 IP", example: "127.0.0.1" })
  operatorIp!: string;

  /** 操作地点 */
  @ApiPropertyOptional({
    description: "操作地点",
    type: String,
    nullable: true,
  })
  operatorLocation?: string | null;

  /** 部门 ID */
  @ApiPropertyOptional({ description: "部门 ID", type: String, nullable: true })
  deptId?: string | null;

  /** 部门名称 */
  @ApiPropertyOptional({
    description: "部门名称",
    type: String,
    nullable: true,
  })
  deptName?: string | null;

  /** 操作状态（1 成功 0 失败） */
  @ApiProperty({
    description: "操作状态（1 成功 0 失败）",
    enum: [...LOG_STATUS_VALUES],
    example: 1,
  })
  status!: number;

  /** 请求耗时（毫秒） */
  @ApiProperty({ description: "请求耗时（毫秒）", example: 45 })
  costTime!: number;

  /** 操作时间 */
  @ApiProperty({ description: "操作时间", example: "2026-10-27T12:00:00.000Z" })
  operationTime!: string;
}

/** 操作日志完整响应（详情/删除） */
export class OperationLogResponseDto extends OperationLogSummaryDto {
  /** 请求参数 */
  @ApiPropertyOptional({
    description: "请求参数",
    type: String,
    nullable: true,
  })
  operationParam?: string | null;

  /** 响应结果 */
  @ApiPropertyOptional({
    description: "响应结果",
    type: String,
    nullable: true,
  })
  operationResult?: string | null;

  /** 错误堆栈 */
  @ApiPropertyOptional({
    description: "错误堆栈",
    type: String,
    nullable: true,
  })
  errorStack?: string | null;
}

/** 登录日志响应 */
export class LoginLogResponseDto {
  /** 日志 ID */
  @ApiProperty({ description: "日志 ID", example: "1" })
  infoId!: string;

  /** 用户名 */
  @ApiProperty({ description: "用户名", example: "admin" })
  username!: string;

  /** 登录 IP */
  @ApiProperty({ description: "登录 IP", example: "127.0.0.1" })
  ipAddress!: string;

  /** 登录地点 */
  @ApiProperty({ description: "登录地点", example: "内网" })
  loginLocation!: string;

  /** 浏览器 */
  @ApiProperty({ description: "浏览器", example: "Chrome" })
  browser!: string;

  /** 操作系统 */
  @ApiProperty({ description: "操作系统", example: "macOS" })
  operationSystem!: string;

  /** 登录状态（1 成功 0 失败） */
  @ApiProperty({
    description: "登录状态（1 成功 0 失败）",
    enum: [...LOG_STATUS_VALUES],
    example: 1,
  })
  status!: number;

  /** 提示消息 */
  @ApiProperty({ description: "提示消息", example: "登录成功" })
  msg!: string;

  /** 登录时间 */
  @ApiPropertyOptional({
    description: "登录时间",
    type: String,
    nullable: true,
  })
  loginTime?: string | null;
}

/** 操作日志分页列表响应 */
export class OperationLogListResponseDto extends PaginationResponseDto {
  /** 操作日志列表 */
  @ApiProperty({ description: "操作日志列表", type: [OperationLogSummaryDto] })
  rows!: OperationLogSummaryDto[];
}

/** 登录日志分页列表响应 */
export class LoginLogListResponseDto extends PaginationResponseDto {
  /** 登录日志列表 */
  @ApiProperty({ description: "登录日志列表", type: [LoginLogResponseDto] })
  rows!: LoginLogResponseDto[];
}

/**
 * @file 个人数据导出响应 DTO
 *
 * 描述 `GET /auth/export-data` 返回的 JSON 结构，供 Swagger 与前端
 * 生成类型使用。导出内容只包含当前登录用户自己的数据。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

/** 账户资料 */
export class AccountExportProfileDto {
  @ApiProperty({ description: "用户 ID" })
  id!: string;

  @ApiProperty({ description: "用户名" })
  username!: string;

  @ApiProperty({ description: "昵称" })
  nickname!: string;

  @ApiProperty({ description: "邮箱" })
  email!: string;

  @ApiProperty({ description: "手机号" })
  phoneNumber!: string;

  @ApiProperty({ description: "头像地址" })
  avatar!: string;

  @ApiProperty({ description: "状态（0=停用 1=正常）" })
  status!: number;

  @ApiPropertyOptional({ description: "部门 ID", nullable: true })
  deptId?: string | null;

  @ApiPropertyOptional({ description: "部门名称", nullable: true })
  deptName?: string | null;

  @ApiProperty({ description: "最近登录 IP" })
  loginIp!: string;

  @ApiPropertyOptional({
    description: "最近登录时间（ISO 8601）",
    nullable: true,
  })
  loginDate?: string | null;

  @ApiProperty({ description: "创建时间（ISO 8601）" })
  createTime!: string;

  @ApiProperty({ description: "更新时间（ISO 8601）" })
  updateTime!: string;

  @ApiPropertyOptional({ description: "备注", nullable: true })
  remark?: string | null;
}

/** 角色关联 */
export class AccountExportRoleDto {
  @ApiProperty({ description: "角色 ID" })
  id!: string;

  @ApiProperty({ description: "角色标识" })
  key!: string;

  @ApiProperty({ description: "角色名称" })
  name!: string;
}

/** 登录记录 */
export class AccountExportLoginDto {
  @ApiProperty({ description: "登录时间（ISO 8601）" })
  loginTime!: string;

  @ApiProperty({ description: "登录 IP" })
  ipAddress!: string;

  @ApiProperty({ description: "登录地点" })
  loginLocation!: string;

  @ApiProperty({ description: "浏览器" })
  browser!: string;

  @ApiProperty({ description: "操作系统" })
  operationSystem!: string;

  @ApiProperty({ description: "状态（0=失败 1=成功）" })
  status!: number;

  @ApiProperty({ description: "提示消息" })
  msg!: string;

  @ApiProperty({ description: "是否来自归档表" })
  archived!: boolean;
}

/** 操作记录 */
export class AccountExportOperationDto {
  @ApiProperty({ description: "操作时间（ISO 8601）" })
  operationTime!: string;

  @ApiProperty({ description: "业务模块" })
  requestModule!: string;

  @ApiProperty({ description: "请求 URL" })
  requestUrl!: string;

  @ApiProperty({ description: "操作 IP" })
  operatorIp!: string;

  @ApiProperty({ description: "操作状态（0=失败 1=成功）" })
  status!: number;

  @ApiProperty({ description: "耗时（毫秒）" })
  costTime!: number;

  @ApiProperty({ description: "是否来自归档表" })
  archived!: boolean;
}

/** 个人数据导出结果 */
export class AccountDataExportDto {
  @ApiProperty({ description: "导出时间（ISO 8601）" })
  exportedAt!: string;

  @ApiProperty({ description: "导出格式版本" })
  formatVersion!: number;

  @ApiProperty({ description: "账户资料", type: AccountExportProfileDto })
  account!: AccountExportProfileDto;

  @ApiProperty({ description: "角色关联", type: [AccountExportRoleDto] })
  roles!: AccountExportRoleDto[];

  @ApiProperty({ description: "登录记录", type: [AccountExportLoginDto] })
  loginHistory!: AccountExportLoginDto[];

  @ApiProperty({
    description: "操作记录",
    type: [AccountExportOperationDto],
  })
  operationHistory!: AccountExportOperationDto[];

  @ApiProperty({ description: "数据范围与保留期说明" })
  notice!: string;
}

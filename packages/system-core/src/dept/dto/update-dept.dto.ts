/**
 * @file 更新部门请求 DTO
 *
 * 定义更新部门接口的请求参数结构，所有字段可选
 */

import {
  IsString,
  IsOptional,
  IsNotEmpty,
  IsInt,
  Max,
  IsEmail,
  IsIn,
  MaxLength,
  Min,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBigIntId, IsOptionalNotNull, Trim } from "@uniplate/server-core";
import { Type } from "class-transformer";
import { STATUS_VALUES } from "@uniplate/contracts";

/** 更新部门请求数据传输对象 */
export class UpdateDeptDto {
  @ApiPropertyOptional({ description: "部门名称" })
  @IsOptionalNotNull()
  @Trim()
  @IsNotEmpty({ message: "部门名称不能为空" })
  @IsString()
  @MaxLength(64, { message: "部门名称不能超过64个字符" })
  deptName?: string;

  @ApiPropertyOptional({ description: "父部门ID" })
  // 显式传入 null 时返回 400，避免服务层 BigInt(null) 抛 500
  @IsOptionalNotNull()
  @IsBigIntId({
    allowZero: true,
    message: "父部门ID必须为非负整数字符串且不能超出 int8 范围",
  })
  parentId?: string;

  @ApiPropertyOptional({
    description: "显示顺序",
    minimum: 0,
    maximum: 2_147_483_647,
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @Min(0, { message: "排序号不能为负数" })
  @Max(2_147_483_647, { message: "排序号超出允许范围" })
  orderNum?: number;

  @ApiPropertyOptional({ description: "负责人", type: String, nullable: true })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64, { message: "负责人不能超过64个字符" })
  leader?: string | null;

  @ApiPropertyOptional({
    description: "联系电话",
    type: String,
    nullable: true,
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(18, { message: "联系电话不能超过18个字符" })
  // 只限制长度：历史数据里的座机/分机号不应阻塞部门编辑，
  // 与用户 DTO 的处理保持一致（格式由业务方自行约定）。
  phone?: string | null;

  @ApiPropertyOptional({ description: "邮箱", type: String, nullable: true })
  @IsOptional()
  @Trim()
  @IsEmail({}, { message: "邮箱格式不正确" })
  @MaxLength(128, { message: "邮箱不能超过128个字符" })
  @IsString()
  email?: string | null;

  @ApiPropertyOptional({
    description: "状态(1正常 0停用)",
    enum: [...STATUS_VALUES],
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(正常)" })
  status?: number;
}

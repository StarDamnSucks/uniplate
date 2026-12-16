/**
 * @file 更新用户请求 DTO
 *
 * 定义更新用户接口的请求参数结构，所有字段可选
 */

import {
  IsString,
  IsOptional,
  IsNotEmpty,
  IsEmail,
  IsInt,
  IsArray,
  ArrayMaxSize,
  IsIn,
  MaxLength,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsBigIntId, IsOptionalNotNull, Trim } from "@uniplate/server-core";
import { Type } from "class-transformer";
import { STATUS_VALUES } from "@uniplate/contracts";

/** 更新用户请求数据传输对象 */
export class UpdateUserDto {
  @ApiPropertyOptional({ description: "用户名" })
  @IsOptionalNotNull()
  @Trim()
  @IsNotEmpty({ message: "用户名不能为空" })
  @IsString()
  @MaxLength(64, { message: "用户名不能超过64个字符" })
  username?: string;

  @ApiPropertyOptional({ description: "昵称" })
  @IsOptionalNotNull()
  @Trim()
  @IsNotEmpty({ message: "昵称不能为空" })
  @IsString()
  @MaxLength(32, { message: "昵称不能超过32个字符" })
  nickname?: string;

  @ApiPropertyOptional({ description: "邮箱", type: String, nullable: true })
  @IsOptional()
  @Trim()
  @IsEmail({}, { message: "邮箱格式不正确" })
  @MaxLength(128, { message: "邮箱不能超过128个字符" })
  email?: string | null;

  @ApiPropertyOptional({ description: "手机号", type: String, nullable: true })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(18, { message: "手机号不能超过18个字符" })
  phoneNumber?: string | null;

  @ApiPropertyOptional({
    description: "状态(1正常 0停用)",
    enum: [...STATUS_VALUES],
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(正常)" })
  status?: number;

  @ApiPropertyOptional({ description: "部门ID", type: String, nullable: true })
  @IsOptional()
  @IsString()
  @IsBigIntId({ message: "部门ID必须为正整数字符串" })
  deptId?: string | null;

  @ApiPropertyOptional({ description: "角色ID列表", type: [String] })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(50, { message: "单次最多分配50个角色" })
  @IsString({ each: true })
  @IsBigIntId({ each: true, message: "角色ID必须为正整数字符串" })
  roleIds?: string[];
}

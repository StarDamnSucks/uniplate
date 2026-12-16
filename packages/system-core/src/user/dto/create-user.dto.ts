/**
 * @file 创建用户请求 DTO
 *
 * 定义创建用户接口的请求参数结构，使用 class-validator 进行参数校验
 */

import {
  IsString,
  IsNotEmpty,
  IsEmail,
  IsInt,
  IsArray,
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  MinLength,
  MaxLength,
  Matches,
  Validate,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBigIntId,
  IsNotCommonPasswordConstraint,
  IsOptionalNotNull,
  MaxByteLength,
  Trim,
} from "@uniplate/server-core";
import { Type } from "class-transformer";
import { STATUS_VALUES } from "@uniplate/contracts";

/** 创建用户请求数据传输对象 */
export class CreateUserDto {
  @ApiProperty({ description: "用户名" })
  @Trim()
  @IsNotEmpty({ message: "用户名不能为空" })
  @IsString()
  @MaxLength(64, { message: "用户名不能超过64个字符" })
  username!: string;

  @ApiProperty({ description: "昵称" })
  @Trim()
  @IsNotEmpty({ message: "昵称不能为空" })
  @IsString()
  @MaxLength(32, { message: "昵称不能超过32个字符" })
  nickname!: string;

  @ApiProperty({ description: "密码" })
  @IsNotEmpty({ message: "密码不能为空" })
  @IsString()
  @MinLength(8, { message: "密码最少8位" })
  @Matches(/^(?=.*[A-Za-z])(?=.*\d).+$/, {
    message: "密码必须包含字母和数字",
  })
  @Validate(IsNotCommonPasswordConstraint)
  @MaxLength(128, { message: "密码不能超过128个字符" })
  @MaxByteLength(72, { message: "密码不能超过72字节" })
  password!: string;

  @ApiPropertyOptional({ description: "邮箱" })
  @IsOptionalNotNull()
  @Trim()
  @IsEmail({}, { message: "邮箱格式不正确" })
  @MaxLength(128, { message: "邮箱不能超过128个字符" })
  email?: string;

  @ApiPropertyOptional({ description: "手机号" })
  @IsOptionalNotNull()
  @Trim()
  @IsString()
  @MaxLength(18, { message: "手机号不能超过18个字符" })
  phoneNumber?: string;

  @ApiPropertyOptional({
    description: "首次登录是否必须修改密码",
    default: false,
  })
  @IsOptionalNotNull()
  @IsBoolean()
  mustChangePassword?: boolean;

  @ApiPropertyOptional({
    description: "状态(1正常 0停用)",
    enum: [...STATUS_VALUES],
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(正常)" })
  status?: number;

  @ApiPropertyOptional({ description: "部门ID" })
  @IsOptionalNotNull()
  @IsString()
  @IsBigIntId({ message: "部门ID必须为正整数字符串" })
  deptId?: string;

  @ApiPropertyOptional({ description: "角色ID列表", type: [String] })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(50, { message: "单次最多分配50个角色" })
  @IsString({ each: true })
  @IsBigIntId({ each: true, message: "角色ID必须为正整数字符串" })
  roleIds?: string[];
}

/**
 * @file 创建角色请求 DTO
 *
 * 定义创建角色接口的请求参数结构，使用 class-validator 进行参数校验
 */

import {
  IsString,
  IsOptional,
  IsNotEmpty,
  IsIn,
  IsInt,
  IsArray,
  ArrayMaxSize,
  MaxLength,
  Min,
  Max,
  Matches,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsBigIntId, IsOptionalNotNull, Trim } from "@uniplate/server-core";
import { Type } from "class-transformer";
import {
  DATA_SCOPE,
  DATA_SCOPE_VALUES,
  STATUS,
  STATUS_VALUES,
} from "@uniplate/contracts";

/** 创建角色请求数据传输对象 */
export class CreateRoleDto {
  @ApiProperty({ description: "角色名称" })
  @Trim()
  @IsNotEmpty({ message: "角色名称不能为空" })
  @IsString()
  @MaxLength(32, { message: "角色名称不能超过32个字符" })
  roleName!: string;

  @ApiProperty({ description: "角色标识" })
  @Trim()
  @IsNotEmpty({ message: "角色标识不能为空" })
  @IsString()
  @MaxLength(128, { message: "角色标识不能超过128个字符" })
  @Matches(/^[a-zA-Z][a-zA-Z0-9_]*$/, {
    message: "角色标识只能包含字母、数字和下划线，且以字母开头",
  })
  roleKey!: string;

  @ApiPropertyOptional({
    description: "显示顺序",
    default: 0,
    minimum: 0,
    maximum: 2_147_483_647,
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @Min(0, { message: "显示顺序不能为负数" })
  @Max(2_147_483_647, { message: "显示顺序超出允许范围" })
  roleSort?: number;

  @ApiPropertyOptional({
    description: "数据权限范围(1-5)",
    enum: [...DATA_SCOPE_VALUES],
    default: DATA_SCOPE.SELF,
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @IsIn(DATA_SCOPE_VALUES, { message: "数据权限范围必须为 1-5" })
  dataScope?: number;

  @ApiPropertyOptional({
    description: "状态(1正常 0停用)",
    enum: [...STATUS_VALUES],
    default: STATUS.ENABLED,
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(正常)" })
  status?: number;

  @ApiPropertyOptional({ description: "备注", type: String, nullable: true })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(512, { message: "备注不能超过512个字符" })
  remark?: string | null;
  @ApiPropertyOptional({ description: "自定义数据权限部门ID列表", type: [String] })
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMaxSize(200, { message: "单次最多分配200个部门" })
  @IsString({ each: true })
  @IsBigIntId({ each: true, message: "部门ID必须为正整数字符串" })
  deptIds?: string[];

}

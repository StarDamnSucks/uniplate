/**
 * @file 更新角色请求 DTO
 *
 * 定义更新角色接口的请求参数结构，所有字段可选
 */

import {
  IsString,
  IsOptional,
  IsNotEmpty,
  IsIn,
  IsInt,
  MaxLength,
  Min,
  Max,
  Matches,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptionalNotNull, Trim } from "@uniplate/server-core";
import { Type } from "class-transformer";
import {
  DATA_SCOPE_VALUES,
  STATUS_VALUES,
} from "@uniplate/contracts";

/** 更新角色请求数据传输对象 */
export class UpdateRoleDto {
  @ApiPropertyOptional({ description: "角色名称" })
  @IsOptionalNotNull()
  @Trim()
  @IsNotEmpty({ message: "角色名称不能为空" })
  @IsString()
  @MaxLength(32, { message: "角色名称不能超过32个字符" })
  roleName?: string;

  @ApiPropertyOptional({ description: "角色标识" })
  @IsOptionalNotNull()
  @Trim()
  @IsNotEmpty({ message: "角色标识不能为空" })
  @IsString()
  @MaxLength(128, { message: "角色标识不能超过128个字符" })
  @Matches(/^[a-zA-Z][a-zA-Z0-9_]*$/, {
    message: "角色标识只能包含字母、数字和下划线，且以字母开头",
  })
  roleKey?: string;

  @ApiPropertyOptional({
    description: "显示顺序",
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
  })
  @IsOptionalNotNull()
  @Type(() => Number)
  @IsInt()
  @IsIn(DATA_SCOPE_VALUES, { message: "数据权限范围必须为 1-5" })
  dataScope?: number;

  @ApiPropertyOptional({
    description: "状态(1正常 0停用)",
    enum: [...STATUS_VALUES],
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
}

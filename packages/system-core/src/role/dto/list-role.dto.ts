/**
 * @file 角色列表查询 DTO
 *
 * 定义角色列表接口的查询参数结构，继承分页参数
 */

import {
  IsOptional,
  IsString,
  IsInt,
  IsIn,
  MaxLength,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { PaginationDto, Trim } from "@uniplate/server-core";
import { STATUS_VALUES } from "@uniplate/contracts";

/** 角色列表查询数据传输对象 */
export class ListRoleDto extends PaginationDto {
  @ApiPropertyOptional({ description: "角色名称（模糊查询）" })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(32)
  roleName?: string;

  @ApiPropertyOptional({ description: "角色标识（模糊查询）" })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(128)
  roleKey?: string;

  @ApiPropertyOptional({
    description: "状态(1正常 0停用)",
    enum: [...STATUS_VALUES],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(正常)" })
  status?: number;
}

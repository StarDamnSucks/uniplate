/**
 * @file 功能开关列表查询 DTO
 */

import { IsOptional, IsString, MaxLength } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { PaginationDto, Trim } from "@uniplate/server-core";

/** 功能开关列表查询数据传输对象 */
export class ListFeatureFlagDto extends PaginationDto {
  /** 开关标识（模糊查询） */
  @ApiPropertyOptional({ description: "开关标识（模糊查询）" })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  flagKey?: string;
}

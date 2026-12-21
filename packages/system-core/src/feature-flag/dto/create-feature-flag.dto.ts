/**
 * @file 创建功能开关请求 DTO
 */

import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBigIntId,
  IsOptionalNotNull,
  ToInt,
  Trim,
} from "@uniplate/server-core";

/** 开关标识：小写字母开头，允许小写字母、数字、下划线、连字符与点 */
export const FEATURE_FLAG_KEY_PATTERN = /^[a-z][a-z0-9_.-]{0,99}$/;

/** 创建功能开关请求数据传输对象 */
export class CreateFeatureFlagDto {
  /** 开关标识（唯一，创建后不可修改，业务代码按它读取开关） */
  @ApiProperty({ description: "开关标识（唯一，创建后不可修改）", example: "new-dashboard" })
  @Trim()
  @IsNotEmpty({ message: "开关标识不能为空" })
  @IsString()
  @MaxLength(100, { message: "开关标识不能超过100个字符" })
  @Matches(FEATURE_FLAG_KEY_PATTERN, {
    message: "开关标识必须以小写字母开头，只能包含小写字母、数字、下划线、连字符和点",
  })
  flagKey!: string;

  /** 说明 */
  @ApiPropertyOptional({ description: "说明", default: "" })
  @IsOptionalNotNull()
  @Trim()
  @IsString()
  @MaxLength(255, { message: "说明不能超过255个字符" })
  description?: string;

  /** 总开关（默认关闭） */
  @ApiPropertyOptional({ description: "总开关（默认关闭）", default: false })
  @IsOptionalNotNull()
  @IsBoolean({ message: "总开关必须为布尔值" })
  enabled?: boolean;

  /** 灰度百分比 0-100 */
  @ApiPropertyOptional({ description: "灰度百分比（0-100）", default: 0 })
  @IsOptionalNotNull()
  @ToInt()
  @IsInt({ message: "灰度百分比必须为整数" })
  @Min(0, { message: "灰度百分比不能小于0" })
  @Max(100, { message: "灰度百分比不能超过100" })
  rolloutPercent?: number;

  /** 用户白名单 ID 列表 */
  @ApiPropertyOptional({
    description: "用户白名单 ID 列表（字符串形式的 BigInt ID）",
    type: [String],
    default: [],
  })
  @IsOptionalNotNull()
  @IsArray({ message: "用户白名单必须为ID数组" })
  @ArrayMaxSize(500, { message: "用户白名单不能超过500个" })
  @IsBigIntId({ each: true, message: "用户白名单必须为正整数字符串" })
  targetUserIds?: string[];

  /** 角色白名单 ID 列表 */
  @ApiPropertyOptional({
    description: "角色白名单 ID 列表（字符串形式的 BigInt ID）",
    type: [String],
    default: [],
  })
  @IsOptionalNotNull()
  @IsArray({ message: "角色白名单必须为ID数组" })
  @ArrayMaxSize(500, { message: "角色白名单不能超过500个" })
  @IsBigIntId({ each: true, message: "角色白名单必须为正整数字符串" })
  targetRoleIds?: string[];
}

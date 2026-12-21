/**
 * @file 更新功能开关请求 DTO
 *
 * 开关标识 flagKey 创建后不可修改：业务代码按 key 引用开关，改动 key 会让
 * 引用静默退回默认关闭。不支持修改的字段被 ValidationPipe 以 400 拒绝。
 */

import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import {
  IsBigIntId,
  IsOptionalNotNull,
  ToInt,
  Trim,
} from "@uniplate/server-core";

/** 更新功能开关请求数据传输对象 */
export class UpdateFeatureFlagDto {
  /** 说明 */
  @ApiPropertyOptional({ description: "说明", maxLength: 255 })
  @IsOptionalNotNull()
  @Trim()
  @IsString()
  @MaxLength(255, { message: "说明不能超过255个字符" })
  description?: string;

  /** 总开关 */
  @ApiPropertyOptional({ description: "总开关（关闭时一律走旧路径）" })
  @IsOptionalNotNull()
  @IsBoolean({ message: "总开关必须为布尔值" })
  enabled?: boolean;

  /** 灰度百分比 0-100 */
  @ApiPropertyOptional({ description: "灰度百分比（0-100）" })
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
  })
  @IsOptionalNotNull()
  @IsArray({ message: "角色白名单必须为ID数组" })
  @ArrayMaxSize(500, { message: "角色白名单不能超过500个" })
  @IsBigIntId({ each: true, message: "角色白名单必须为正整数字符串" })
  targetRoleIds?: string[];
}

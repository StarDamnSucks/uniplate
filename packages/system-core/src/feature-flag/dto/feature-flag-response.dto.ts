/**
 * @file 功能开关响应 DTO
 *
 * 字段以 Prisma select 的真实返回为准；service 用 DtoConforms 在编译期校验
 * 本文件与 Prisma 行（经 JSON 序列化：bigint → string，Date → ISO 字符串）一致。
 */

import { ApiProperty } from "@nestjs/swagger";
import { PaginationResponseDto } from "@uniplate/server-core";

/** 功能开关响应 */
export class FeatureFlagResponseDto {
  /** 开关 ID */
  @ApiProperty({ description: "开关 ID", example: "1" })
  flagId!: string;

  /** 开关标识 */
  @ApiProperty({ description: "开关标识", example: "new-dashboard" })
  flagKey!: string;

  /** 说明 */
  @ApiProperty({ description: "说明", example: "新版工作台灰度开关" })
  description!: string;

  /** 总开关（关闭时一律走旧路径） */
  @ApiProperty({ description: "总开关（关闭时一律走旧路径）", example: false })
  enabled!: boolean;

  /** 灰度百分比 0-100 */
  @ApiProperty({ description: "灰度百分比（0-100）", example: 10 })
  rolloutPercent!: number;

  /** 用户白名单 ID 列表 */
  @ApiProperty({
    description: "用户白名单 ID 列表",
    type: [String],
    example: [],
  })
  targetUserIds!: string[];

  /** 角色白名单 ID 列表 */
  @ApiProperty({
    description: "角色白名单 ID 列表",
    type: [String],
    example: [],
  })
  targetRoleIds!: string[];

  /** 创建时间 */
  @ApiProperty({ description: "创建时间", type: String })
  createTime!: string;

  /** 更新时间 */
  @ApiProperty({ description: "更新时间", type: String })
  updateTime!: string;
}

/** 功能开关分页列表响应 */
export class FeatureFlagListResponseDto extends PaginationResponseDto {
  /** 功能开关列表 */
  @ApiProperty({ description: "功能开关列表", type: [FeatureFlagResponseDto] })
  rows!: FeatureFlagResponseDto[];
}

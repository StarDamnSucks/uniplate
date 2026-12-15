import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

/**
 * 敏感信息查看审计请求
 *
 * 只记录“谁在什么场景查看了哪个字段”，不记录被查看的明文值。
 */
export class SensitiveAccessDto {
  /** 场景标识，例如 user-list */
  @ApiProperty({ description: "场景标识", example: "user-list" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  scene!: string;

  /** 字段名，例如 email */
  @ApiProperty({ description: "字段名", example: "email" })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  field!: string;

  /** 被查看记录主键，便于审计定位 */
  @ApiPropertyOptional({ description: "被查看记录主键", example: "1" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  targetId?: string;
}

/**
 * @file 敏感信息查看 DTO
 *
 * 服务端在真实读取路径上返回敏感字段并写审计；请求只能收窄字段，
 * 不能指定明文内容，也不能自行声明「已查看」。
 */

import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, MaxLength } from "class-validator";

/** 敏感字段查看的查询参数 */
export class SensitiveFieldQueryDto {
  /** 只查看单个字段；省略时返回该记录全部可查看字段 */
  @ApiPropertyOptional({ description: "字段名", example: "email" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  field?: string;
}

/** 敏感字段查看响应 */
export class SensitiveFieldsResponseDto {
  /** 字段名 → 明文值（无值时为空对象或 null） */
  @ApiProperty({
    description: "字段名到值的映射",
    type: "object",
    additionalProperties: { type: "string", nullable: true },
    example: { email: "alice@example.com" },
  })
  fields!: Record<string, string | null>;
}

/**
 * @file 分页响应 DTO
 *
 * 为 Swagger 提供统一分页元信息，业务列表响应 DTO 继承本类。
 */

import { ApiProperty } from "@nestjs/swagger";

/** 分页响应元信息 */
export class PaginationResponseDto {
  /** 总记录数 */
  @ApiProperty({ description: "总记录数", example: 100 })
  total!: number;

  /** 当前页码 */
  @ApiProperty({ description: "当前页码", example: 1 })
  pageNum!: number;

  /** 每页条数 */
  @ApiProperty({ description: "每页条数", example: 10 })
  pageSize!: number;
}

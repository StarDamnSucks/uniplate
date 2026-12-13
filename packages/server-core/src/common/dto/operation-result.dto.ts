/**
 * @file 通用操作结果 DTO
 *
 * 描述删除、批量操作等接口的简单响应结构。
 */

import { ApiProperty } from "@nestjs/swagger";

/** 操作成功响应 */
export class SuccessResponseDto {
  /** 是否成功 */
  @ApiProperty({ description: "是否成功", example: true })
  success!: boolean;
}

/** 批量操作影响行数响应 */
export class CountResponseDto {
  /** 受影响记录数 */
  @ApiProperty({ description: "受影响记录数", example: 3 })
  count!: number;
}

/**
 * @file 健康检查响应 DTO
 *
 * 描述 /health 接口返回的应用依赖状态。
 * 该 DTO 留在 apps/admin-api 而非某个领域包：健康检查是应用级端点，
 * 不属于 user/role/menu/dept/log 任一业务域。
 */

import { ApiProperty } from "@nestjs/swagger";

/** 健康检查响应 */
export class HealthResponseDto {
  /** 总体状态 */
  @ApiProperty({ description: "总体状态", example: "ok" })
  status!: string;

  /** 数据库状态 */
  @ApiProperty({ description: "数据库状态", example: "connected" })
  database!: string;

  /** Redis 状态 */
  @ApiProperty({ description: "Redis 状态", example: "connected" })
  redis!: string;
}

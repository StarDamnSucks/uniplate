/**
 * @file 菜单树查询参数 DTO
 *
 * 定义查询菜单树接口的请求参数结构
 */

import { IsOptional, IsNumber, IsIn } from "class-validator";
import { Type } from "class-transformer";
import { ApiPropertyOptional } from "@nestjs/swagger";

/** 菜单树查询参数 DTO */
export class MenuTreeQueryDto {
  @ApiPropertyOptional({
    description: "菜单类型(0目录 1菜单 2按钮)",
    enum: [0, 1, 2],
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsIn([0, 1, 2], { message: "菜单类型必须为 0、1 或 2" })
  menuType?: number;
}

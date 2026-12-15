/**
 * @file 菜单树查询参数 DTO
 *
 * 定义查询菜单树接口的请求参数结构
 */

import { IsOptional, IsNumber, IsIn } from "class-validator";
import { Type } from "class-transformer";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { MENU_TYPE_VALUES } from "@uniplate/contracts";

/** 菜单树查询参数 DTO */
export class MenuTreeQueryDto {
  @ApiPropertyOptional({
    description: "菜单类型(0目录 1菜单 2按钮)",
    enum: [...MENU_TYPE_VALUES],
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @IsIn(MENU_TYPE_VALUES, { message: "菜单类型必须为 0、1 或 2" })
  menuType?: number;
}

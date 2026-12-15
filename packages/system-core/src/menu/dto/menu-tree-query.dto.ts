/**
 * @file 菜单树查询参数 DTO
 *
 * 定义查询菜单树接口的请求参数结构
 */

import { IsOptional, IsInt, IsIn } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";
import { ToNumber } from "@uniplate/server-core";
import { MENU_TYPE_VALUES } from "@uniplate/contracts";

/** 菜单树查询参数 DTO */
export class MenuTreeQueryDto {
  @ApiPropertyOptional({
    description: "菜单类型(0目录 1菜单 2按钮)",
    enum: [...MENU_TYPE_VALUES],
  })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @IsIn(MENU_TYPE_VALUES, { message: "菜单类型必须为 0、1 或 2" })
  menuType?: number;
}

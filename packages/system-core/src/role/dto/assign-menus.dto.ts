/**
 * @file 角色菜单分配 DTO
 *
 * 定义角色关联菜单接口的请求参数结构
 */

import { IsArray, IsString, ArrayMaxSize } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import { IsBigIntId } from "@uniplate/server-core";

/** 角色菜单分配数据传输对象 */
export class AssignMenusDto {
  @ApiProperty({ description: "菜单ID列表", type: [String] })
  @IsArray()
  @ArrayMaxSize(200, { message: "单次最多分配200个菜单" })
  @IsString({ each: true, message: "菜单ID必须为字符串" })
  @IsBigIntId({ each: true, message: "菜单ID必须为正整数字符串" })
  menuIds!: string[];
}

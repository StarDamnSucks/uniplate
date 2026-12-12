/**
 * @file 分配角色部门请求 DTO
 */

import { ApiProperty } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsString } from "class-validator";
import { IsBigIntId } from "@uniplate/server-core";

/** 分配角色自定义数据权限部门 */
export class AssignDeptsDto {
  @ApiProperty({ description: "部门 ID 列表", type: [String] })
  @IsArray({ message: "deptIds 必须为数组" })
  @ArrayMaxSize(200, { message: "单次最多分配200个部门" })
  @IsString({ each: true })
  @IsBigIntId({ each: true, message: "部门ID必须为正整数字符串" })
  deptIds!: string[];
}

/**
 * @file 批量删除用户请求 DTO
 *
 * 定义批量删除用户接口的请求参数结构
 */

import {
  IsArray,
  ArrayNotEmpty,
  ArrayMaxSize,
  IsString,
} from "class-validator";
import { ApiProperty } from "@nestjs/swagger";
import { IsBigIntId } from "@uniplate/server-core";

/** 批量删除用户请求 DTO */
export class BatchRemoveUserDto {
  @ApiProperty({ description: "用户ID列表", type: [String] })
  @IsArray()
  @ArrayNotEmpty({ message: "用户ID列表不能为空" })
  @ArrayMaxSize(100, { message: "单次最多删除100个用户" })
  @IsString({ each: true, message: "用户ID必须为字符串" })
  @IsBigIntId({ each: true, message: "用户ID必须为正整数字符串" })
  ids!: string[];
}

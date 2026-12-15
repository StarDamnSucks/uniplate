/**
 * @file 批量更新用户状态请求 DTO
 *
 * 定义批量启用/停用用户接口的请求参数结构
 */

import {
  IsArray,
  ArrayNotEmpty,
  ArrayMaxSize,
  IsString,
  IsInt,
  IsIn,
} from "class-validator";
import { Type } from "class-transformer";
import { ApiProperty } from "@nestjs/swagger";
import { IsBigIntId } from "@uniplate/server-core";
import { STATUS_VALUES } from "@uniplate/contracts";

/** 批量更新用户状态请求 DTO */
export class BatchUpdateUserStatusDto {
  @ApiProperty({ description: "用户ID列表", type: [String] })
  @IsArray()
  @ArrayNotEmpty({ message: "用户ID列表不能为空" })
  @ArrayMaxSize(100, { message: "单次最多操作100个用户" })
  @IsString({ each: true, message: "用户ID必须为字符串" })
  @IsBigIntId({ each: true, message: "用户ID必须为正整数字符串" })
  ids!: string[];

  @ApiProperty({
    description: "状态(1启用 0停用)",
    enum: [...STATUS_VALUES],
  })
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: "状态必须为 0(停用) 或 1(启用)" })
  status!: number;
}

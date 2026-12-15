/**
 * @file 用户列表查询 DTO
 *
 * 定义用户列表接口的查询参数结构，继承分页参数
 */

import {
  IsOptional,
  IsString,
  IsInt,
  IsIn,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBigIntId, PaginationDto, Trim } from '@uniplate/server-core';
import { STATUS_VALUES } from '@uniplate/contracts';

/** 用户列表查询数据传输对象 */
export class ListUserDto extends PaginationDto {
  @ApiPropertyOptional({ description: '用户名或昵称（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  keyword?: string;

  @ApiPropertyOptional({ description: '用户名（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  username?: string;

  @ApiPropertyOptional({
    description: '状态(1正常 0停用)',
    enum: [...STATUS_VALUES],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(STATUS_VALUES, { message: '状态必须为 0(停用) 或 1(正常)' })
  status?: number;

  @ApiPropertyOptional({ description: '邮箱（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(128)
  email?: string;

  @ApiPropertyOptional({ description: '部门ID（精确匹配；0 表示未分配部门）' })
  @IsOptional()
  @IsString()
  @IsBigIntId({ allowZero: true, message: "部门ID必须为非负整数字符串" })
  deptId?: string;
}

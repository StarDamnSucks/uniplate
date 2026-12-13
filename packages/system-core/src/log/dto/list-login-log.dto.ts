/**
 * @file 登录日志查询 DTO
 *
 * 定义登录日志列表接口的查询参数结构，继承分页参数
 */

import {
  IsOptional,
  IsString,
  IsInt,
  IsDateString,
  Min,
  Max,
  MaxLength,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { PaginationDto, Trim } from '@uniplate/server-core';

/** 登录日志查询数据传输对象 */
export class ListLoginLogDto extends PaginationDto {
  @ApiPropertyOptional({ description: '用户名（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  username?: string;

  @ApiPropertyOptional({ description: 'IP 地址（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(128)
  ipaddr?: string;

  @ApiPropertyOptional({ description: '登录状态(1成功 0失败)' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(1)
  status?: number;

  @ApiPropertyOptional({ description: '开始时间' })
  @IsOptional()
  @IsDateString()
  startTime?: string;

  @ApiPropertyOptional({ description: '结束时间' })
  @IsOptional()
  @IsDateString()
  endTime?: string;
}

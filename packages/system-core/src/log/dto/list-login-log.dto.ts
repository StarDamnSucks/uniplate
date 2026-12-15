/**
 * @file 登录日志查询 DTO
 *
 * 定义登录日志列表接口的查询参数结构，继承分页参数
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
import {
  IsZonedIsoDateTime,
  PaginationDto,
  Trim,
} from '@uniplate/server-core';
import { LOG_STATUS_VALUES } from '@uniplate/contracts';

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

  @ApiPropertyOptional({
    description: '登录状态(1成功 0失败)',
    enum: [...LOG_STATUS_VALUES],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(LOG_STATUS_VALUES, { message: '状态必须为 0(失败) 或 1(成功)' })
  status?: number;

  @ApiPropertyOptional({
    description: '开始时间（必须带时区，如 2026-01-01T00:00:00+08:00）',
    example: '2026-01-01T00:00:00+08:00',
  })
  @IsOptional()
  @IsZonedIsoDateTime()
  startTime?: string;

  @ApiPropertyOptional({
    description: '结束时间（必须带时区，如 2026-01-02T00:00:00+08:00）',
    example: '2026-01-02T00:00:00+08:00',
  })
  @IsOptional()
  @IsZonedIsoDateTime()
  endTime?: string;
}

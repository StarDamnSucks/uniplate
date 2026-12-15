/**
 * @file 操作日志查询 DTO
 *
 * 定义操作日志列表接口的查询参数结构，继承分页参数
 */

import {
  IsOptional,
  IsString,
  IsInt,
  IsIn,
  Min,
  Max,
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

/** 操作日志查询数据传输对象 */
export class ListOperationLogDto extends PaginationDto {
  @ApiPropertyOptional({ description: '操作标题（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  title?: string;

  @ApiPropertyOptional({ description: '操作人用户名（模糊查询）' })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  operName?: string;

  @ApiPropertyOptional({
    description: '操作人用户名（兼容旧参数名，模糊查询）',
  })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  username?: string;

  @ApiPropertyOptional({
    description: '操作状态(1成功 0失败)',
    enum: [...LOG_STATUS_VALUES],
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @IsIn(LOG_STATUS_VALUES, { message: '状态必须为 0(失败) 或 1(成功)' })
  status?: number;

  @ApiPropertyOptional({ description: '业务类型' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(32767)
  businessType?: number;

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

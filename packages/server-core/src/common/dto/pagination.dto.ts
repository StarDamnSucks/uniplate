/**
 * @file 分页查询 DTO
 *
 * 通用分页查询参数，用于列表接口的分页请求
 */

import {
  IsOptional,
  IsInt,
  IsIn,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

import {
  DEFAULT_PAGE_NUM,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_NUM,
  MAX_PAGE_SIZE,
} from '../utils/pagination';
import { Trim } from '../decorators/trim.decorator';
import { ToNumber } from '../decorators/to-number.decorator';

/** 分页查询数据传输对象 */
export class PaginationDto {
  @ApiPropertyOptional({
    description: '页码',
    default: DEFAULT_PAGE_NUM,
    minimum: 1,
    maximum: MAX_PAGE_NUM,
  })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  // 与 getPaginationArgs 的上限共用同一常量：越界直接 400，
  // 而不是让服务端静默返回被钳制后的页码。
  @Max(MAX_PAGE_NUM, { message: '页码超出允许范围' })
  pageNum?: number = DEFAULT_PAGE_NUM;

  @ApiPropertyOptional({
    description: '每页条数',
    default: DEFAULT_PAGE_SIZE,
    minimum: 1,
    maximum: MAX_PAGE_SIZE,
  })
  @IsOptional()
  @ToNumber()
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  pageSize?: number = DEFAULT_PAGE_SIZE;

  // 排序字段的取值白名单由各列表接口在服务层声明：DTO 只校验形状，
  // 白名单外字段由 buildOrderBy 返回 400。
  @ApiPropertyOptional({ description: "排序字段（需在接口白名单内）" })
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(64)
  sortField?: string;

  @ApiPropertyOptional({
    description: "排序方向",
    enum: ["asc", "desc"],
    default: "asc",
  })
  @IsOptional()
  @IsIn(["asc", "desc"], { message: "排序方向必须为 asc 或 desc" })
  sortOrder?: "asc" | "desc";
}

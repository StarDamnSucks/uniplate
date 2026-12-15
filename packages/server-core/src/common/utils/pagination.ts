/**
 * @file 通用分页查询工具
 *
 * 提供标准化的分页参数解析和空结果回退，消除各服务中重复的分页逻辑。
 * 所有服务的 list 接口统一使用本工具构建分页参数，保持行为一致。
 *
 * @example
 * ```typescript
 * const { skip, take, pageNum, pageSize } = getPaginationArgs(query);
 * const [rows, total] = await Promise.all([
 *   this.prisma.sysUser.findMany({ where, skip, take }),
 *   this.prisma.sysUser.count({ where }),
 * ]);
 * return { rows, total, pageNum, pageSize };
 * ```
 */

import { BadRequestException } from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";

/** 分页查询通用 DTO 字段 */
export interface PaginationQuery {
  /** 页码，从 1 开始 */
  pageNum?: number | string;
  /** 每页条数 */
  pageSize?: number | string;
}

/** 分页查询结果 */
export interface PaginatedResult<T> {
  /** 当前页数据行 */
  rows: T[];
  /** 总记录数 */
  total: number;
  /** 当前页码 */
  pageNum: number;
  /** 每页条数 */
  pageSize: number;
}

/** 解析后的分页参数 */
export interface PaginationArgs {
  /** Prisma skip 值（用于 findMany） */
  skip: number;
  /** Prisma take 值（用于 findMany） */
  take: number;
  /** 当前页码 */
  pageNum: number;
  /** 每页条数 */
  pageSize: number;
}

/** 默认页码（与 PaginationDto 的字段默认值共用） */
export const DEFAULT_PAGE_NUM = 1;
/** 默认每页条数（与 PaginationDto 的字段默认值共用） */
export const DEFAULT_PAGE_SIZE = 10;
/** 单页最大条数（PaginationDto 的 @Max 与解析层共用同一常量） */
export const MAX_PAGE_SIZE = 100;
/**
 * 最大页码，避免深分页把数据库拖入大 OFFSET 扫描。
 *
 * 必须与 `PaginationDto` 的 `@Max` 共用同一常量：此前 DTO 允许 1,000,000
 * 而解析层钳制到 10,000，请求 `pageNum=20000` 会静默返回第 10000 页的数据，
 * 前端分页条与用户操作不符且没有任何提示。
 */
export const MAX_PAGE_NUM = 10_000;

/**
 * 解析分页查询参数，返回 Prisma 查询所需的 skip/take 值
 *
 * 统一处理 string/number 类型转换和默认值，避免各服务重复解析逻辑。
 * 校验语义与 `PaginationDto` 一致：非法值抛出 400，而不是静默钳制。
 *
 * @param query - 可选的分页查询参数
 * @returns 分页参数对象，包含 skip、take、pageNum、pageSize
 * @throws BadRequestException 页码/每页条数不是允许范围内的整数时抛出
 */
export function getPaginationArgs(query?: PaginationQuery): PaginationArgs {
  const pageNum = parsePageParam(
    query?.pageNum,
    "页码",
    DEFAULT_PAGE_NUM,
    MAX_PAGE_NUM,
  );
  const pageSize = parsePageParam(
    query?.pageSize,
    "每页条数",
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
  );
  return {
    skip: (pageNum - 1) * pageSize,
    take: pageSize,
    pageNum,
    pageSize,
  };
}

/**
 * 解析单个分页参数
 *
 * 与 `PaginationDto` 的校验语义保持一致：缺省时取默认值，显式传入非法值
 * （0、负数、小数、NaN、超过上限）一律 400，而不是静默钳制或回退默认值，
 * 否则非 HTTP 入口会拿到与用户请求不一致的页码。
 *
 * @param raw - 原始参数（字符串或数字）
 * @param fieldName - 字段名（用于错误消息）
 * @param fallback - 缺省值
 * @param max - 允许的最大值
 * @returns 合法的整数值
 * @throws BadRequestException 参数不是 [1, max] 范围内的整数时抛出
 */
function parsePageParam(
  raw: number | string | undefined,
  fieldName: string,
  fallback: number,
  max: number,
): number {
  if (raw === undefined || raw === null) return fallback;
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new BadRequestException({
      code: ERROR_CODES.BAD_REQUEST,
      message: `${fieldName}必须为 1-${max} 的整数`,
    });
  }
  return value;
}

// ===================================================================
// 时间范围分页查询（日志等场景）
// ===================================================================

/** 支持时间范围过滤的分页查询参数 */
export interface TimeRangeQuery extends PaginationQuery {
  /** 开始时间（ISO 格式，必须包含时间部分） */
  startTime?: string;
  /** 结束时间（ISO 格式，必须包含时间部分） */
  endTime?: string;
}

/** 纯日期（YYYY-MM-DD）不含时区，按 UTC 零点解析会在 UTC+8 下丢 8 小时 */
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 解析时间范围边界
 *
 * 只拒绝 date-only 与非法日期：`new Date("2026-11-11")` 按 UTC 零点解析，
 * UTC+8 用户查「11 日」会漏掉当天 08:00-24:00 的日志——与 `date-validation.ts`
 * 专门防住的是同一个坑，这里把同一个约束补到查询入口。带时间或时区的值按原义解析。
 *
 * @param value - 原始时间字符串
 * @param fieldName - 字段名（用于错误消息）
 * @throws BadRequestException 值为 date-only 或无法解析时抛出
 */
function parseTimeBound(value: string, fieldName: string): Date {
  if (DATE_ONLY_PATTERN.test(value.trim())) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 必须包含时间部分（如 2026-01-01T00:00:00+08:00），避免按 UTC 零点解析造成时区偏移` });
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 必须为有效的 ISO 时间` });
  }
  return date;
}

/**
 * 带时间范围过滤的通用分页查询
 *
 * 封装 findMany + count 的并行查询模式，并自动注入时间范围条件。
 * 适用于操作日志/登录日志等需要按时间筛选的记录查询。
 * findManyFn/countFn 的入参使用 any 以兼容 Prisma 严格的模型类型，
 * 调用方在回调中传递的 Prisma 操作自然具备类型安全。
 *
 * @param findManyFn - Prisma model 的 findMany 调用函数
 * @param countFn - Prisma model 的 count 调用函数
 * @param baseWhere - 已由 filter builder 构建的查询条件
 * @param query - 分页 + 时间范围查询参数
 * @param timeField - 时间字段名（如 'operationTime' / 'loginTime'）
 * @param orderBy - 排序条件，支持对象或数组，如 { operationTime: 'desc' } 或 [{ operationTime: 'desc' }, { operationId: 'desc' }]
 * @returns 分页查询结果
 *
 * @example
 * ```typescript
 * const result = await paginatedTimeQuery(
 *   (args) => this.prisma.sysOperationLog.findMany(args),
 *   (args) => this.prisma.sysOperationLog.count(args),
 *   baseWhere,
 *   query,
 *   'operationTime',
 *   { operationTime: 'desc' },
 * );
 *
 * // 多字段稳定排序
 * await paginatedTimeQuery(
 *   (args) => this.prisma.sysOperationLog.findMany(args),
 *   (args) => this.prisma.sysOperationLog.count(args),
 *   baseWhere,
 *   query,
 *   'operationTime',
 *   [{ operationTime: 'desc' }, { operationId: 'desc' }],
 * );
 * ```
 */
export async function paginatedTimeQuery<T>(
  findManyFn: (args: any) => Promise<T[]>,
  countFn: (args: any) => Promise<number>,
  baseWhere: Record<string, unknown>,
  query: TimeRangeQuery,
  timeField: string,
  orderBy: unknown,
): Promise<PaginatedResult<T>> {
  const where = { ...baseWhere };
  const start = query.startTime
    ? parseTimeBound(query.startTime, "开始时间")
    : undefined;
  const end = query.endTime
    ? parseTimeBound(query.endTime, "结束时间")
    : undefined;
  if (start && end && start.getTime() > end.getTime()) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: "开始时间不能晚于结束时间" });
  }
  if (start || end) {
    // 与调用方已有条件合并而不是覆盖：旧实现直接赋值 {} 会丢掉 equals/not 等条件
    const existing = where[timeField];
    where[timeField] = {
      ...(existing && typeof existing === "object" ? existing : {}),
      ...(start ? { gte: start } : {}),
      ...(end ? { lte: end } : {}),
    };
  }

  const { skip, take, pageNum, pageSize } = getPaginationArgs(query);

  const [rows, total] = await Promise.all([
    findManyFn({ where, orderBy, skip, take }),
    countFn({ where }),
  ]);

  return { rows, total, pageNum, pageSize };
}

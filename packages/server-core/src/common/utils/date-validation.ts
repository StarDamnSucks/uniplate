/**
 * @file 日期校验工具
 *
 * 提供统一的日期格式校验和范围校验逻辑，
 * 消除各服务中重复的日期校验代码。
 */

import { BadRequestException } from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";

/**
 * 带显式时区的完整 ISO 时间（Z 或 ±HH:mm / ±HHmm）
 *
 * date-only（YYYY-MM-DD）会被 JS 按 UTC 零点解析，无时区的 date-time 又会
 * 按运行时本地时区解析；两者都会让同一份输入随部署时区漂移。时间边界
 * 一律要求显式时区，避免「同一天」在不同服务器上含义不同。
 */
export const ZONED_ISO_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})$/;

/** 日期校验配置 */
export interface DateValidationOptions {
  /** 字段名（用于错误消息） */
  fieldName?: string;
  /** 最早允许的日期（默认 2020-01-01） */
  minDate?: Date;
  /**
   * 最小保留天数：清理截止时间必须早于「当前时间 - N 天」
   * 默认 0 表示不额外限制
   */
  minRetentionDays?: number;
}

/**
 * 校验日期字符串并返回 Date 对象
 *
 * 校验规则：
 * 1. 必须是有效的 ISO 日期格式
 * 2. 不能是未来日期
 * 3. 不能早于最小日期（默认 2020-01-01），防止误删全部数据
 *
 * @param dateStr - 待校验的日期字符串
 * @param options - 可选配置
 * @returns 解析后的 Date 对象
 * @throws BadRequestException 日期格式无效、是未来日期或早于最小日期时抛出
 */
export function validateDateParam(
  dateStr: string,
  options?: DateValidationOptions,
): Date {
  const fieldName = options?.fieldName ?? "date";
  // 下限显式按 UTC 零点定义：date-only 字符串虽然也按 UTC 解析，但含义
  // 不直观，错误消息里的日期与真实边界（UTC+8 服务器上是本地 08:00）对不上。
  // 写死 UTC 并在消息中带完整时刻，保证任何部署时区下边界都一致。
  const minDate = options?.minDate ?? new Date(Date.UTC(2020, 0, 1));
  const minRetentionDays = options?.minRetentionDays ?? 0;

  // 只接受带时区的完整 ISO 时间。date-only（YYYY-MM-DD）会被 JS 按
  // UTC 零点解析，无时区的 date-time 又会按服务器本地时区解析，
  // 两者都会导致日志多删/少删，因此统一要求显式时区。
  if (!ZONED_ISO_DATETIME_PATTERN.test(dateStr)) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 必须为包含时区的完整 ISO 时间（如 2026-01-01T00:00:00+08:00）` });
  }

  const date = new Date(dateStr);
  if (isNaN(date.getTime())) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 必须为有效的 ISO 日期格式` });
  }
  if (date > new Date()) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 不能是未来日期` });
  }
  if (minRetentionDays > 0) {
    const retentionFloor = new Date(
      Date.now() - minRetentionDays * 24 * 60 * 60 * 1000,
    );
    if (date > retentionFloor) {
      throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 不能晚于 ${minRetentionDays} 天前，日志保留期不足` });
    }
  }
  if (date < minDate) {
    throw new BadRequestException({ code: ERROR_CODES.BAD_REQUEST, message: `${fieldName} 不能早于 ${minDate.toISOString()}` });
  }

  return date;
}

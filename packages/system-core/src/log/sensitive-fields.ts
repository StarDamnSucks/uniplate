/**
 * @file 敏感字段读取工具
 *
 * 各业务域共用的小工具：校验客户端请求的字段名是否在白名单内，
 * 并从数据库行里挑出要返回的字段。
 */

import { BadRequestException } from "@nestjs/common";
import type { ErrorCode } from "@uniplate/contracts";

/**
 * 校验并展开请求的字段
 *
 * 省略 field 时返回全部允许字段（编辑表单一次取全）；
 * 指定 field 时必须在白名单内，否则按调用方给定的错误码返回 400。
 *
 * @param requested - 客户端请求的字段名
 * @param allowed - 该场景允许查看的字段
 * @param errorCode - 字段非法时使用的域内错误码
 * @returns 实际要读取并返回的字段列表
 */
export function resolveSensitiveFields(
  requested: string | undefined,
  allowed: readonly string[],
  errorCode: ErrorCode,
): string[] {
  if (!requested) return [...allowed];
  if (!allowed.includes(requested)) {
    throw new BadRequestException({
      code: errorCode,
      message: `不支持查看字段：${requested}`,
    });
  }
  return [requested];
}

/**
 * 从查询结果中挑出指定字段
 *
 * 值统一归一为 `string | null`，避免 BigInt/Date 等类型混入响应。
 *
 * @param row - 数据库查询结果
 * @param fields - 需要返回的字段名
 * @returns 字段名 → 值
 */
export function pickSensitiveFields(
  row: Record<string, unknown>,
  fields: string[],
): Record<string, string | null> {
  const picked: Record<string, string | null> = {};
  for (const field of fields) {
    const value = row[field];
    picked[field] =
      typeof value === "string" && value.length > 0 ? value : null;
  }
  return picked;
}

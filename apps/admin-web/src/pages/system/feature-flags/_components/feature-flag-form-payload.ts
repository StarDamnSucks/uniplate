/**
 * @file 功能开关表单 schema 与提交数据构建
 */

import { z } from "zod";

/** 开关标识格式（与后端 CreateFeatureFlagDto 的校验保持一致） */
const FLAG_KEY_PATTERN = /^[a-z][a-z0-9_.-]{0,99}$/;

/** PostgreSQL bigint 上限 */
const MAX_BIGINT_ID = 9223372036854775807n;

/**
 * 解析逗号/空白分隔的 ID 列表文本
 *
 * @param text - 表单输入（如 "1, 2, 3"）
 * @returns 去重后的正整数 ID 数组；含非法 ID 时返回 null
 */
export function parseIdList(text: string): string[] | null {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const parts = trimmed.split(/[\s,，]+/).filter(Boolean);
  const ids: string[] = [];
  for (const part of parts) {
    if (!/^[1-9]\d*$/.test(part)) return null;
    if (BigInt(part) > MAX_BIGINT_ID) return null;
    if (!ids.includes(part)) ids.push(part);
  }
  return ids;
}

/** 功能开关表单校验 */
export const featureFlagFormSchema = z.object({
  flagKey: z
    .string()
    .trim()
    .min(1, "请输入开关标识")
    .max(100, "开关标识不能超过100个字符")
    .regex(
      FLAG_KEY_PATTERN,
      "开关标识必须以小写字母开头，只能包含小写字母、数字、下划线、连字符和点",
    ),
  description: z.string().max(255, "说明不能超过255个字符"),
  enabled: z.boolean(),
  rolloutPercent: z
    .string()
    .regex(/^\d+$/, "灰度百分比必须为非负整数")
    .refine((value) => Number(value) <= 100, "灰度百分比不能超过100"),
  targetUserIds: z
    .string()
    .refine(
      (value) => parseIdList(value) !== null,
      "用户白名单必须是逗号分隔的正整数 ID",
    ),
  targetRoleIds: z
    .string()
    .refine(
      (value) => parseIdList(value) !== null,
      "角色白名单必须是逗号分隔的正整数 ID",
    ),
});

export type FeatureFlagFormValues = z.infer<typeof featureFlagFormSchema>;

/**
 * 构建功能开关提交数据
 *
 * flagKey 创建后不可修改，不随 PATCH 提交；白名单文本转为去重后的 ID 数组。
 */
export function buildFeatureFlagPayload(values: FeatureFlagFormValues) {
  return {
    description: values.description.trim(),
    enabled: values.enabled,
    rolloutPercent: Number(values.rolloutPercent),
    targetUserIds: parseIdList(values.targetUserIds) ?? [],
    targetRoleIds: parseIdList(values.targetRoleIds) ?? [],
  };
}

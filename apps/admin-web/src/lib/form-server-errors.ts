/**
 * @file 服务端字段错误回填
 *
 * 后端把「用户名已存在」「同级部门名称已存在」这类唯一约束/业务校验
 * 失败统一放在响应 message 里，不带结构化字段信息。若只弹 toast，
 * 用户仍不知道改哪个输入框。
 *
 * 这里按「消息正则 → 表单字段」的规则表把错误写回 react-hook-form，
 * 让对应字段直接标红并聚焦。规则由各表单自己维护（逐表单映射）。
 */
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";

/** 一条映射规则：命中 pattern 时把错误写到 field */
export interface ServerFieldRule<T extends FieldValues> {
  /** 服务端消息匹配规则 */
  pattern: RegExp;
  /** 目标表单字段 */
  field: Path<T>;
  /** 可选的展示文案，默认沿用服务端消息 */
  message?: string;
}

/**
 * 按规则把服务端错误写回表单字段
 *
 * @param form - react-hook-form 实例
 * @param serverMessage - 服务端返回的错误消息
 * @param rules - 映射规则，按顺序匹配，命中第一条即返回
 * @returns 是否命中任一规则
 *
 * @example
 * ```ts
 * onError: (_error, message) =>
 *   applyServerFieldError(form, message, [
 *     { pattern: /用户名已存在/, field: "username" },
 *   ]),
 * ```
 */
export function applyServerFieldError<T extends FieldValues>(
  form: UseFormReturn<T>,
  serverMessage: string,
  rules: ServerFieldRule<T>[],
): boolean {
  if (!serverMessage) return false;

  for (const rule of rules) {
    if (!rule.pattern.test(serverMessage)) continue;
    form.setError(
      rule.field,
      { type: "server", message: rule.message ?? serverMessage },
      { shouldFocus: true },
    );
    return true;
  }
  return false;
}

/**
 * @file 校验错误消息工具
 *
 * 把 class-validator 返回的嵌套 ValidationError 树拍平成
 * 「字段路径: 错误消息」列表，供全局 ValidationPipe 的 exceptionFactory 使用。
 * 这样响应体里能直接看到是哪个字段不合法，而不是只有笼统的 400。
 */

import type { ValidationError } from "class-validator";

/**
 * 递归收集字段级校验错误消息
 *
 * 嵌套对象/数组的字段用点号拼接完整路径（如 `auth.username`、`deptIds.0`）。
 *
 * @param errors - class-validator 返回的错误树
 * @param parentPath - 父级字段路径，递归时由调用方传入
 * @returns 形如 `username: 用户名不能为空` 的消息列表
 */
export function collectValidationMessages(
  errors: readonly ValidationError[],
  parentPath = "",
): string[] {
  const messages: string[] = [];
  for (const error of errors) {
    const path = parentPath ? `${parentPath}.${error.property}` : error.property;
    if (error.constraints) {
      for (const message of Object.values(error.constraints)) {
        messages.push(`${path}: ${message}`);
      }
    }
    if (error.children?.length) {
      messages.push(...collectValidationMessages(error.children, path));
    }
  }
  return messages;
}

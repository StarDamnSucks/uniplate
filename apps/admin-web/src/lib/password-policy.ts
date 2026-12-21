/**
 * @file 前端密码策略
 *
 * 弱口令表直接复用 `@uniplate/contracts/client` 的共享契约，与后端
 * `packages/server-core/src/common/validators/password-policy.ts` 使用同一份数据；
 * 长度/字节限制也保持一致，避免「前端通过、后端 400」。
 */

import { isCommonPassword } from "@uniplate/contracts/client";

/** bcrypt 最大有效字节数（超出会被静默截断） */
const MAX_PASSWORD_BYTES = 72;
/** 数据库列宽 */
const MAX_PASSWORD_LENGTH = 128;

/**
 * 校验密码强度
 *
 * @param value - 明文密码；空值返回 null（是否必填由调用方决定）
 * @returns 错误文案；通过时返回 null
 */
export function validatePassword(value: string): string | null {
  if (!value) return null;
  if (value.length < 8) return "密码至少8个字符";
  if (!/[A-Za-z]/.test(value)) return "密码必须包含字母";
  if (!/\d/.test(value)) return "密码必须包含数字";
  if (value.length > MAX_PASSWORD_LENGTH) return "密码不能超过128个字符";
  if (new TextEncoder().encode(value).length > MAX_PASSWORD_BYTES) {
    return "密码不能超过72字节";
  }
  if (isCommonPassword(value)) {
    return "密码过于简单，请更换";
  }
  return null;
}

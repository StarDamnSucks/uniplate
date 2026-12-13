/**
 * @file 前端密码策略
 *
 * 与后端 `packages/server-core/src/common/validators/password-policy.ts`
 * 保持同一份常见弱口令列表与长度/字节限制，避免「前端通过、后端 400」。
 */

/** 常见弱口令（小写比较） */
const COMMON_PASSWORDS = new Set([
  "12345678",
  "123456789",
  "1234567890",
  "password",
  "password1",
  "password123",
  "passw0rd",
  "p@ssw0rd",
  "qwerty123",
  "qwertyuiop",
  "1q2w3e4r",
  "1qaz2wsx",
  "zaq12wsx",
  "asdfghjk",
  "admin123",
  "admin1234",
  "welcome1",
  "letmein",
  "iloveyou",
  "monkey123",
  "dragon123",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "master123",
  "shadow123",
  "superman",
  "trustno1",
]);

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
  if (COMMON_PASSWORDS.has(value.trim().toLowerCase())) {
    return "密码过于简单，请更换";
  }
  return null;
}

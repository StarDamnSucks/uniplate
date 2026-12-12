/**
 * @file 密码策略
 *
 * 拦截常见弱口令，避免用户设置 password123 等易猜密码。
 * 仅用于新建/重置密码；登录校验不限制历史密码。
 */

import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";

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

/** 是否常见弱口令（大小写不敏感） */
export function isCommonPassword(value: string): boolean {
  return COMMON_PASSWORDS.has(value.trim().toLowerCase());
}

/** class-validator 约束：禁止常见弱口令 */
@ValidatorConstraint({ name: "isNotCommonPassword", async: false })
export class IsNotCommonPasswordConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    return typeof value !== "string" || !isCommonPassword(value);
  }

  defaultMessage(): string {
    return "密码过于简单，请更换";
  }
}

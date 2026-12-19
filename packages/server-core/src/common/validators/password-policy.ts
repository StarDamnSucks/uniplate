/**
 * @file 密码策略
 *
 * 拦截常见弱口令，避免用户设置 password123 等易猜密码；弱口令表与前端、
 * seed 共用 `@uniplate/contracts` 中的同一份数据，避免各层列表漂移。
 * 仅用于新建/重置密码；登录校验不限制历史密码。
 */

import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";
import { isCommonPassword } from "@uniplate/contracts";

export { isCommonPassword };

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

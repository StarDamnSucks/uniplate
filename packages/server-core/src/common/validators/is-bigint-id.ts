/**
 * @file BigInt ID 字符串校验
 *
 * 请求体/查询参数中的 ID 以字符串传输，仅校验数字格式仍可能超出
 * PostgreSQL int8 上限并触发 Prisma P2023（最终变成 500）。
 */

import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";

/** PostgreSQL bigint 上限 */
const MAX_INT8 = 9223372036854775807n;

/** class-validator 约束：合法 int8 字符串 */
@ValidatorConstraint({ name: "isBigIntId", async: false })
export class IsBigIntIdConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    if (typeof value !== "string") return false;

    const allowZero = Boolean(args.constraints[0]);
    // 与 ParseBigIntPipe 保持一致：除单独的 "0" 外不接受前导零
    const pattern = allowZero ? /^(0|[1-9]\d*)$/ : /^[1-9]\d*$/;
    if (!pattern.test(value)) return false;

    try {
      return BigInt(value) <= MAX_INT8;
    } catch {
      return false;
    }
  }

  defaultMessage(args: ValidationArguments): string {
    const allowZero = Boolean(args.constraints[0]);
    return allowZero
      ? `${args.property} 必须为非负整数字符串`
      : `${args.property} 必须为正整数字符串`;
  }
}

/** 声明 BigInt ID 校验；`allowZero` 用于 0 也是合法值的筛选参数 */
export function IsBigIntId(
  options?: ValidationOptions & { allowZero?: boolean },
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      target: object.constructor,
      propertyName,
      ...(options !== undefined ? { options } : {}),
      constraints: [options?.allowZero ?? false],
      validator: IsBigIntIdConstraint,
    });
  };
}

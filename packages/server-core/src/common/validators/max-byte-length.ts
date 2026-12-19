/**
 * @file UTF-8 字节长度校验
 *
 * bcrypt 只使用密码的前 72 字节，超过部分会被静默忽略。
 * 用一个字节级约束避免中文等多字节密码在 72 字符以内仍被截断。
 */

import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";

/** class-validator 约束：UTF-8 字节长度上限 */
@ValidatorConstraint({ name: "maxByteLength", async: false })
export class MaxByteLengthConstraint implements ValidatorConstraintInterface {
  validate(value: unknown, args: ValidationArguments): boolean {
    if (typeof value !== "string") return true;
    const max = Number(args.constraints[0]);
    return Buffer.byteLength(value, "utf8") <= max;
  }

  defaultMessage(args: ValidationArguments): string {
    return `长度不能超过 ${args.constraints[0]} 字节`;
  }
}

/** 声明 UTF-8 字节长度上限 */
export function MaxByteLength(max: number, options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      target: object.constructor,
      propertyName,
      ...(options !== undefined ? { options } : {}),
      constraints: [max],
      validator: MaxByteLengthConstraint,
    });
  };
}

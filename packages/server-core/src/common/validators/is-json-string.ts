/**
 * @file JSON 字符串校验
 *
 * 用于 metaInfo 等「内容本身是一段 JSON」的字符串字段。
 * 必须是注册过的约束类：class-validator 的 @Validate() 只认
 * @ValidatorConstraint 注册过的约束，直接传匿名函数会被静默忽略。
 */

import {
  registerDecorator,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";

/** JSON 字符串校验约束实现 */
@ValidatorConstraint({ name: "isJsonString", async: false })
export class IsJsonStringConstraint implements ValidatorConstraintInterface {
  /**
   * 校验值是否为可 JSON.parse 的字符串
   *
   * @param value - 待校验值
   * @returns 合法 JSON 字符串时为 true
   */
  validate(value: unknown): boolean {
    if (typeof value !== "string") return false;
    try {
      JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  }

  /** 默认错误消息 */
  defaultMessage(): string {
    return "必须为合法的 JSON 字符串";
  }
}

/**
 * 校验字段是合法 JSON 字符串的装饰器
 *
 * @param validationOptions - class-validator 校验选项（可自定义 message）
 */
export function IsJsonString(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      target: object.constructor,
      propertyName,
      ...(validationOptions !== undefined ? { options: validationOptions } : {}),
      constraints: [],
      validator: IsJsonStringConstraint,
    });
  };
}

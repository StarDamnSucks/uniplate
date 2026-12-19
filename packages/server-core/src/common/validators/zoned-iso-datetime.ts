/**
 * @file 带显式时区的 ISO 时间校验
 *
 * 日志筛选/清理等时间边界必须是带时区的完整 ISO 时间：
 * date-only 按 UTC 零点解析，无时区的 date-time 按服务器本地时区解析，
 * 同一份输入会随部署时区漂移。
 */

import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from "class-validator";
import { ZONED_ISO_DATETIME_PATTERN } from "../utils/date-validation";

/** class-validator 约束：带显式时区的完整 ISO 时间 */
@ValidatorConstraint({ name: "isZonedIsoDateTime", async: false })
export class IsZonedIsoDateTimeConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    if (typeof value !== "string") return false;
    const trimmed = value.trim();
    return (
      ZONED_ISO_DATETIME_PATTERN.test(trimmed) &&
      !Number.isNaN(new Date(trimmed).getTime())
    );
  }

  defaultMessage(args: ValidationArguments): string {
    return `${args.property} 必须为包含时区的完整 ISO 时间（如 2026-01-01T00:00:00+08:00 或 2026-01-01T00:00:00Z）`;
  }
}

/** 声明「带显式时区的完整 ISO 时间」校验 */
export function IsZonedIsoDateTime(options?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      target: object.constructor,
      propertyName,
      ...(options !== undefined ? { options } : {}),
      validator: IsZonedIsoDateTimeConstraint,
    });
  };
}

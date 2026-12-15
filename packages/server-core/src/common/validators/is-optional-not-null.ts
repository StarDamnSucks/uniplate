/**
 * @file 可选但拒绝 null 的字段校验
 */

import { ValidateIf } from "class-validator";

/**
 * 可省略，但显式传 null 时仍执行其余校验器。
 *
 * class-validator 的 @IsOptional() 在值为 null 或 undefined 时都会跳过校验，
 * JSON 请求体里的 null 因此能绕过 @IsArray()/@IsInt() 等约束落到服务层
 * （如 roleIds.map、写入非空列），最终变成 500。这里只跳过 undefined，
 * null 交由后续校验器拒绝并返回 400。
 *
 * 仅用于非空字段；本身可空（`field?: T | null`）的字段继续用 @IsOptional()。
 */
export function IsOptionalNotNull(): PropertyDecorator {
  return ValidateIf((_object: object, value: unknown) => value !== undefined);
}

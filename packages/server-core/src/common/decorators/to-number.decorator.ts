/**
 * @file 数字转换装饰器
 */
import { Transform } from "class-transformer";

/** 合法的十进制整数字符串（允许符号与首尾空白由调用方先 trim） */
const DECIMAL_INTEGER = /^[+-]?\d+$/;

/**
 * 只在字符串是合法十进制整数时转成 number，其余值原样保留。
 *
 * 不用 `Number()` 直接转，是因为它会把 `"0x10"`、`"1e3"` 也解析成数字；
 * 非法值保持原样后交给 `@IsInt()` 等校验器拒绝，不会被静默改写。
 */
function toIntegerOrKeep(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  return DECIMAL_INTEGER.test(trimmed) ? Number(trimmed) : value;
}

/**
 * 把数字型参数转成 number，空串按「未传」处理。
 *
 * class-transformer 的 `@Type(() => Number)` 会把 `""` 转成 `0`，
 * 于是 `?status=` 变成「筛选停用」而不是用户以为的「不筛选」。
 * 这里显式把空串（含纯空白）转为 `undefined`，让 `@IsOptional()` 生效；
 * 非整数字符串则保持原样，避免 `"0x10"` / `"1e3"` 被当成合法数字。
 */
export function ToNumber(): PropertyDecorator {
  return Transform(({ value }) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === "string" && value.trim() === "") return undefined;
    return toIntegerOrKeep(value);
  });
}

/**
 * 把合法的十进制整数字符串转成 number，其余值保持不变。
 *
 * 与 `ToNumber()` 的区别：空串不会按「未传」处理，而是保留 `""`，
 * 这样请求体里的 `status: ""` 会被 `@IsInt()` 拒绝（400），
 * 而不是被 `@Type(() => Number)` 静默转成 `0`（停用）。
 */
export function ToInt(): PropertyDecorator {
  return Transform(({ value }) => {
    return toIntegerOrKeep(value);
  });
}

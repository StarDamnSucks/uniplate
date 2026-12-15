/**
 * @file 数字转换装饰器
 */
import { Transform } from "class-transformer";

/**
 * 把数字型参数转成 number，空串按「未传」处理。
 *
 * class-transformer 的 `@Type(() => Number)` 会把 `""` 转成 `0`，
 * 于是 `?status=` 变成「筛选停用」而不是用户以为的「不筛选」。
 * 这里显式把空串（含纯空白）转为 `undefined`，让 `@IsOptional()` 生效。
 */
export function ToNumber(): PropertyDecorator {
  return Transform(({ value }) => {
    if (value === null || value === undefined) return undefined;
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed === "" ? undefined : Number(trimmed);
    }
    return value;
  });
}

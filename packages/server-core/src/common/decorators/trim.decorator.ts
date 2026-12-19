/**
 * @file 字符串 trim 装饰器
 */
import { Transform } from "class-transformer";

/** 去除字符串首尾空白；非字符串原样返回 */
export function Trim(): PropertyDecorator {
  return Transform(({ value }: { value: unknown }): unknown =>
    typeof value === "string" ? value.trim() : value,
  );
}

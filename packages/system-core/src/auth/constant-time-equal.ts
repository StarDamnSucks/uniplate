import { timingSafeEqual } from "node:crypto";

/**
 * 常量时间字符串比较（按 UTF-8 字节）。
 *
 * `timingSafeEqual` 要求两个 Buffer 等长，否则抛错；长度不同直接返回 false。
 * 长度相等时不存在按字节提前返回的短路，避免通过响应时间推断前缀。
 *
 * @param a - 待比较字符串（通常是服务端期望值）
 * @param b - 待比较字符串（通常来自请求）
 * @returns 两者字节完全一致时为 true
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const expected = Buffer.from(a);
  const actual = Buffer.from(b);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

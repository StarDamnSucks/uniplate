/**
 * 取出数组指定下标的元素；缺失时立即抛错。
 *
 * 用于测试断言前的数组索引，避免 noUncheckedIndexedAccess 下堆砌非空断言。
 */
export function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`数组下标 ${index} 不存在`);
  }
  return item;
}

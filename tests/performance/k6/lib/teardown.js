/**
 * @file k6 teardown：压测结束后校验操作日志指标
 *
 * 读取 /metrics 的累计值并与 setup 快照比较；丢失量增加会抛错，
 * 让本轮压测以非零状态退出。未配置 METRICS_TOKEN 时直接跳过。
 */

import { assertAfterRun } from "./metrics.js";

/**
 * k6 teardown 入口
 *
 * @param {object} data - setup 返回的快照
 */
export function teardown(data) {
  assertAfterRun(data);
}

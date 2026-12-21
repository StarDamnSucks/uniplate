/**
 * @file /metrics 采样辅助
 *
 * 用 k6 顺带抓取 Prometheus 文本指标，把压测结果与应用内部指标对齐：
 * - operation_log_lost_total：操作日志彻底丢失的累计数（要求增量为 0）
 * - operation_log_pending：当前积压（持续增长说明投递跟不上）
 * - process_resident_memory_bytes / nodejs_eventloop_lag_p99_seconds：资源与事件循环
 *
 * 只在配置了 METRICS_TOKEN 时启用；未启用时所有函数返回 null，不产生额外请求。
 */

import http from "k6/http";
import { BASE_URL, METRICS_TOKEN } from "./config.js";

/**
 * 读取一个不带标签的 Prometheus 指标值
 *
 * 带标签的变体（如 `http_request_duration_seconds_bucket{...}`）会被跳过，
 * 避免把多个序列错误相加。
 *
 * @param {string} name - 指标名（不含标签）
 * @param {string} [token] - /metrics 访问令牌，默认取环境变量
 * @returns {number | null} 指标值；未启用、请求失败或指标不存在时为 null
 */
export function readMetric(name, token = METRICS_TOKEN) {
  if (!token) return null;

  const response = http.get(`${BASE_URL}/metrics`, {
    headers: { Authorization: `Bearer ${token}` },
    tags: { name: "metrics_scrape", kind: "read" },
    timeout: "10s",
  });
  if (response.status !== 200) return null;

  let total = 0;
  let found = false;
  for (const line of String(response.body).split("\n")) {
    if (!line.startsWith(name)) continue;
    const parts = line.trim().split(/\s+/);
    if (parts.length < 2) continue;
    // 指标名后紧跟 `{` 说明是带标签的变体，不能与无标签值相加
    if (parts[0].indexOf("{") !== -1) continue;
    const value = Number(parts[1]);
    if (Number.isFinite(value)) {
      total += value;
      found = true;
    }
  }
  return found ? total : null;
}

/**
 * 采样压测开始前的关键指标
 *
 * @returns {{ metricsToken: string, operationLogLost: number | null, operationLogPending: number | null }} 快照
 */
export function sampleBefore() {
  return {
    metricsToken: METRICS_TOKEN,
    operationLogLost: readMetric("operation_log_lost_total"),
    operationLogPending: readMetric("operation_log_pending"),
  };
}

/**
 * 对比压测前后指标并断言
 *
 * teardown 抛异常会让 k6 以非零状态退出，因此这里是有牙的断言，而不是日志。
 *
 * @param {{ metricsToken: string, operationLogLost: number | null, operationLogPending: number | null }} before - setup 快照
 */
export function assertAfterRun(before) {
  if (!before || !before.metricsToken) return;

  const lost = readMetric("operation_log_lost_total");
  if (
    lost !== null &&
    before.operationLogLost !== null &&
    lost > before.operationLogLost
  ) {
    throw new Error(
      `操作日志丢失增量 ${lost - before.operationLogLost}，要求为 0`,
    );
  }

  const pending = readMetric("operation_log_pending");
  if (pending !== null && pending > 1000) {
    console.warn(
      `⚠️ 操作日志积压 ${pending} 条，检查投递队列或数据库写入是否跟不上`,
    );
  }
}

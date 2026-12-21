/**
 * @file k6 尖峰场景
 *
 * 5 VU 稳态 → 30s 内冲到 100 VU → 回到 5 VU，检查超时、重试与恢复速度。
 * 尖峰期间允许 SLO 被打破，但错误率不能失控，回落后的延迟要能恢复。
 *
 * 运行：pnpm test:perf:spike
 */

import { baseOptions, numberFromEnv } from "./lib/config.js";
import { mixed } from "./lib/scenario.js";
import { setup } from "./lib/setup.js";
import { teardown } from "./lib/teardown.js";

export { setup, teardown };
export default mixed;

const peakVus = numberFromEnv("PERF_SPIKE_PEAK_VUS", 100);

export const options = {
  ...baseOptions(),
  scenarios: {
    spike: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 5 },
        { duration: "30s", target: peakVus },
        { duration: "1m", target: 5 },
        { duration: "30s", target: 0 },
      ],
      gracefulRampDown: "30s",
    },
  },
  thresholds: {
    checks: ["rate>0.95"],
    http_req_failed: ["rate<0.05"],
    // 429 单列：尖峰期间不允许限流响应被当成「性能达标」的一部分
    http_rate_limited: ["rate<0.05"],
    "http_req_duration{kind:list,expected_response:true}": ["p(95)<2000"],
  },
};

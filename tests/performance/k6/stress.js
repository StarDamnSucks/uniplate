/**
 * @file k6 压力场景（找拐点）
 *
 * 阶梯升到 100 VU，观察吞吐是否随并发线性增长、p99 在哪个并发开始陡升。
 * 压力测试的目标就是打穿 SLO，因此阈值只保留「不能整片失败」的下限，
 * 不要在 stress 上套用 load 的 SLO 阈值。
 *
 * 运行：pnpm test:perf:stress
 */

import { baseOptions, numberFromEnv } from "./lib/config.js";
import { mixed } from "./lib/scenario.js";
import { setup } from "./lib/setup.js";
import { teardown } from "./lib/teardown.js";

export { setup, teardown };
export default mixed;

const peakVus = numberFromEnv("PERF_STRESS_PEAK_VUS", 100);

export const options = {
  ...baseOptions(),
  scenarios: {
    stress: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "1m", target: 10 },
        { duration: "2m", target: Math.round(peakVus / 2) },
        { duration: "2m", target: peakVus },
        { duration: "1m", target: 0 },
      ],
      gracefulRampDown: "30s",
    },
  },
  thresholds: {
    checks: ["rate>0.95"],
    http_req_failed: ["rate<0.05"],
    // 429 单列：压力场景允许打穿延迟 SLO，但不接受大量限流响应混入结果
    http_rate_limited: ["rate<0.05"],
    "http_req_duration{kind:login,expected_response:true}": ["p(95)<3000"],
  },
};

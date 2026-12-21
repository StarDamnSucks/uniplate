/**
 * @file k6 冒烟场景（PR 门禁用）
 *
 * 1 VU 持续 30s，验证脚本、鉴权、核心读写链路可用，并给出最低限度的延迟门槛。
 * 数据量小时 p99 没有统计意义，因此冒烟只看 p95。
 *
 * 运行：pnpm test:perf:smoke
 */

import {
  baseOptions,
  baseThresholds,
  durationFromEnv,
} from "./lib/config.js";
import { mixed } from "./lib/scenario.js";
import { setup } from "./lib/setup.js";
import { teardown } from "./lib/teardown.js";

export { setup, teardown };
export default mixed;

export const options = {
  ...baseOptions(),
  scenarios: {
    smoke: {
      executor: "constant-vus",
      vus: 1,
      duration: durationFromEnv("PERF_SMOKE_DURATION", "30s"),
      gracefulStop: "10s",
    },
  },
  thresholds: baseThresholds({
    // 冒烟跑在共享 CI runner 上且样本少：放宽总量阈值，只拦明显回归。
    // 严格的 SLO 断言在 load/soak（独立 perf 环境）上执行。
    // 429 单列门槛从 baseThresholds 继承（rate<0.001），不放宽。
    "http_req_duration{expected_response:true}": ["p(95)<1000"],
    // 1 VU 30s 的登录样本只有个位数，p99 等于最大值，不适合做门槛
    "http_req_duration{kind:login,expected_response:true}": ["p(95)<1500"],
    "http_req_duration{kind:list,expected_response:true}": ["p(95)<600"],
    "http_req_duration{kind:write,expected_response:true}": ["p(95)<1000"],
  }),
};

/**
 * @file k6 基线负载场景
 *
 * 20 VU（30s 爬坡 + 4m 保持），用于产出 p50/p95/p99、RPS 与错误率的首版基线。
 * 必须运行在独立 perf 库与真实数据规模上，E2E 小数据集的结果没有参考价值。
 *
 * 运行：pnpm test:perf:load
 */

import { baseOptions, durationFromEnv, numberFromEnv } from "./lib/config.js";
import { mixed } from "./lib/scenario.js";
import { setup } from "./lib/setup.js";
import { teardown } from "./lib/teardown.js";

export { setup, teardown };
export default mixed;

export const options = {
  ...baseOptions(),
  scenarios: {
    load: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        {
          duration: durationFromEnv("PERF_LOAD_RAMP_UP", "30s"),
          target: numberFromEnv("PERF_LOAD_VUS", 20),
        },
        {
          duration: durationFromEnv("PERF_LOAD_HOLD", "4m"),
          target: numberFromEnv("PERF_LOAD_VUS", 20),
        },
        {
          duration: durationFromEnv("PERF_LOAD_RAMP_DOWN", "30s"),
          target: 0,
        },
      ],
      gracefulRampDown: "30s",
    },
  },
};

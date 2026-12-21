/**
 * @file k6 浸泡场景
 *
 * 10 VU 持续 2h，观察内存、数据库连接池、操作日志积压是否随时间漂移。
 * 至少要跑过 JWT 15 分钟有效期和一次日志归档窗口边界。
 *
 * 运行：pnpm test:perf:soak
 */

import {
  baseOptions,
  durationFromEnv,
  numberFromEnv,
} from "./lib/config.js";
import { mixed } from "./lib/scenario.js";
import { setup } from "./lib/setup.js";
import { teardown } from "./lib/teardown.js";

export { setup, teardown };
export default mixed;

export const options = {
  ...baseOptions(),
  scenarios: {
    soak: {
      executor: "constant-vus",
      vus: numberFromEnv("PERF_SOAK_VUS", 10),
      duration: durationFromEnv("PERF_SOAK_DURATION", "2h"),
      gracefulStop: "30s",
    },
  },
};

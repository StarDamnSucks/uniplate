import { defineConfig } from "@playwright/test";

import {
  buildApiEnv,
  E2E_API_PORT,
  E2E_API_URL,
} from "../shared/e2e-env";

/** API 端口可由环境变量覆盖，避免与并行任务冲突 */
const apiPort = E2E_API_PORT;
const apiUrl = E2E_API_URL;

export default defineConfig({
  testDir: "./",
  timeout: 30_000,
  retries: 0,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: apiUrl,
  },
  workers: 1,
  reporter: [["list"]],
  webServer: {
    command: "node -r ts-node/register -r tsconfig-paths/register src/main.ts",
    port: apiPort,
    timeout: 60_000,
    reuseExistingServer: false,
    cwd: "../../apps/admin-api",
    env: buildApiEnv({ port: apiPort, corsOrigin: apiUrl }),
  },
});

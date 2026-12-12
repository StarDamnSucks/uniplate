import { defineConfig } from "@playwright/test";

import {
  buildApiEnv,
  E2E_API_PORT,
  E2E_API_URL,
  E2E_WEB_PORT,
  E2E_WEB_URL,
} from "../shared/e2e-env";

/** 服务端口可由环境变量覆盖，避免与并行任务冲突 */
const apiPort = E2E_API_PORT;
const webPort = E2E_WEB_PORT;
const apiUrl = E2E_API_URL;
const webUrl = E2E_WEB_URL;

export default defineConfig({
  testDir: "./",
  timeout: 90_000,
  retries: 0,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL: webUrl,
    extraHTTPHeaders: {
      Accept: "application/json",
    },
  },
  workers: 1,
  reporter: [["list"]],
  webServer: [
    {
      command:
        "node -r ts-node/register -r tsconfig-paths/register src/main.ts",
      port: apiPort,
      timeout: 90_000,
      reuseExistingServer: false,
      cwd: "../../apps/admin-api",
      env: buildApiEnv({ port: apiPort, corsOrigin: webUrl }),
    },
    {
      command: "node node_modules/vite/bin/vite.js",
      port: webPort,
      timeout: 90_000,
      reuseExistingServer: false,
      cwd: "../../apps/admin-web",
      env: {
        VITE_PORT: String(webPort),
        VITE_API_PROXY_TARGET: apiUrl,
      },
    },
  ],
});

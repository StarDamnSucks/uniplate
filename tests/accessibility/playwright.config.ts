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
  timeout: 60_000,
  retries: 1,
  // 重试后通过也视为失败，避免 axe 偶发违规被静默吞掉
  failOnFlakyTests: true,
  expect: {
    timeout: 15_000,
  },
  use: {
    baseURL: webUrl,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 15_000,
  },
  workers: 1, // 共享 E2E 数据库与 admin 会话，避免并发登录覆盖 refreshTokenHash
  reporter: [
    ["list"],
    ["html", { outputFolder: "../../playwright-report/accessibility" }],
  ],
  webServer: [
    {
      command:
        "node -r ts-node/register -r tsconfig-paths/register src/main.ts",
      port: apiPort,
      timeout: 60_000,
      reuseExistingServer: false,
      cwd: "../../apps/admin-api",
      env: buildApiEnv({ port: apiPort, corsOrigin: webUrl }),
    },
    {
      command: "node node_modules/vite/bin/vite.js",
      port: webPort,
      timeout: 60_000,
      reuseExistingServer: false,
      cwd: "../../apps/admin-web",
      env: {
        VITE_PORT: String(webPort),
        VITE_API_PROXY_TARGET: apiUrl,
      },
    },
  ],
});

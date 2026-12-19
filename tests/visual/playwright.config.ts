import { defineConfig } from "@playwright/test";

import {
  buildApiEnv,
  E2E_API_PORT,
  E2E_API_URL,
  E2E_WEB_PORT,
  E2E_WEB_URL,
} from "../shared/e2e-env";

export default defineConfig({
  testDir: "./",
  timeout: 60_000,
  retries: 0,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.01,
      animations: "disabled",
    },
  },
  use: {
    baseURL: E2E_WEB_URL,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 15_000,
  },
  // 截图基线不带平台后缀，便于本地跨目录复用；CI 默认跳过截图断言
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
  ignoreSnapshots: !!process.env["CI"],
  workers: 1,
  reporter: [["list"]],
  webServer: [
    {
      command:
        "node -r ts-node/register -r tsconfig-paths/register src/main.ts",
      port: E2E_API_PORT,
      timeout: 90_000,
      reuseExistingServer: false,
      cwd: "../../apps/admin-api",
      env: buildApiEnv({
        port: E2E_API_PORT,
        corsOrigin: E2E_WEB_URL,
      }),
    },
    {
      command: "node node_modules/vite/bin/vite.js",
      port: E2E_WEB_PORT,
      timeout: 90_000,
      reuseExistingServer: false,
      cwd: "../../apps/admin-web",
      env: {
        VITE_PORT: String(E2E_WEB_PORT),
        VITE_API_PROXY_TARGET: E2E_API_URL,
      },
    },
  ],
});

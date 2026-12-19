import { defineConfig } from "@playwright/test";

import {
  buildApiEnv,
  E2E_API_PORT,
  E2E_API_URL,
  E2E_WEB_PORT,
  E2E_WEB_URL,
} from "../shared/e2e-env";
import { resolveE2eReportDir } from "../shared/e2e-report.mjs";

/** E2E 服务端口，可由环境变量覆盖，避免与并行任务冲突 */
const apiPort = E2E_API_PORT;
const webPort = E2E_WEB_PORT;
const apiUrl = E2E_API_URL;
const webUrl = E2E_WEB_URL;
const shardIndex = process.env["E2E_SHARD_INDEX"];
const outputDir = shardIndex
  ? `test-results/shard-${shardIndex}`
  : "test-results";
// 单跑 / 分片 / CI 的冒烟与关键路径各用独立目录，避免后一次覆盖前一次报告
const reportDirName = resolveE2eReportDir(process.env);
const reportFolder = `../../playwright-report/${reportDirName}`;

export default defineConfig({
  testDir: "./",
  timeout: 90_000, // 增加测试超时到 90 秒
  retries: 1,
  // 重试后通过的用例视为失败，避免 flake 被静默吞掉
  failOnFlakyTests: true,
  expect: {
    timeout: 20_000, // 增加断言超时到 20 秒
  },
  outputDir,
  use: {
    baseURL: webUrl,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 20_000, // 增加操作超时到 20 秒
    // 忽略 HTTPS 错误（开发环境）
    ignoreHTTPSErrors: true,
  },
  workers: 1, // 共享 E2E 数据库，暂串行执行
  fullyParallel: false, // 共享数据，按文件串行执行
  globalSetup: "./global-setup",
  globalTeardown: "./global-teardown",
  reporter: [
    ["list"],
    [
      "html",
      {
        outputFolder: reportFolder,
        open: "never",
      },
    ],
    [
      "json",
      {
        outputFile: `${reportFolder}/results.json`,
      },
    ],
  ],
  webServer: [
    {
      command:
        "node -r ts-node/register -r tsconfig-paths/register src/main.ts",
      port: apiPort,
      timeout: 90_000, // 增加服务启动超时
      // 默认不复用已有服务；本地排查认证问题时可通过 E2E_REUSE_API=1 复用已启动的 API
      reuseExistingServer: process.env["E2E_REUSE_API"] === "1",
      cwd: "../../apps/admin-api",
      env: buildApiEnv({ port: apiPort, corsOrigin: webUrl }),
    },
    {
      command: "node node_modules/vite/bin/vite.js",
      port: webPort,
      timeout: 90_000, // 增加服务启动超时
      reuseExistingServer: false,
      cwd: "../../apps/admin-web",
      env: {
        VITE_PORT: String(webPort),
        VITE_API_PROXY_TARGET: apiUrl,
      },
    },
  ],
});

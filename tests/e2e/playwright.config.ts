import { resolveE2eReportDir } from "../shared/e2e-report.mjs";
import {
  apiWebServer,
  definePlaywrightConfig,
  webWebServer,
} from "../shared/playwright-config";

const shardIndex = process.env["E2E_SHARD_INDEX"];
const outputDir = shardIndex
  ? `test-results/shard-${shardIndex}`
  : "test-results";
// 单跑 / 分片 / CI 的冒烟与关键路径各用独立目录，避免后一次覆盖前一次报告
const reportDirName = resolveE2eReportDir(process.env);
const reportFolder = `../../playwright-report/${reportDirName}`;

export default definePlaywrightConfig({
  retries: 1,
  // 重试后通过的用例视为失败，避免 flake 被静默吞掉
  failOnFlakyTests: true,
  expect: {
    timeout: 20_000,
  },
  outputDir,
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 20_000,
    // 忽略 HTTPS 错误（开发环境）
    ignoreHTTPSErrors: true,
  },
  // 与其它套件不同：E2E 共享数据，需显式串行执行并挂载全局清理
  fullyParallel: false,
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
  // 默认不复用已有服务；本地排查认证问题时可通过 E2E_REUSE_API=1 复用已启动的 API
  webServer: [
    apiWebServer({
      reuseExistingServer: process.env["E2E_REUSE_API"] === "1",
    }),
    webWebServer(),
  ],
});

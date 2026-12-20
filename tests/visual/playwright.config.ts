import { definePlaywrightConfig } from "../shared/playwright-config";

export default definePlaywrightConfig({
  timeout: 60_000,
  expect: {
    timeout: 15_000,
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.01,
      animations: "disabled",
    },
  },
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 15_000,
  },
  // 截图基线不带平台后缀，便于本地跨目录复用；CI 默认跳过截图断言
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
  ignoreSnapshots: !!process.env["CI"],
});

import { definePlaywrightConfig } from "../shared/playwright-config";

export default definePlaywrightConfig({
  // 失败时的 actual/diff 截图落到仓库根目录，便于 visual 运行脚本与 CI 收集产物
  outputDir: "../../test-results/visual",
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
  // 基线在固定 Linux Playwright 容器（scripts/visual-test.mjs）内生成与校验，
  // 不带平台后缀也无需兼容宿主机渲染；禁止在宿主机直接运行本配置更新截图。
  snapshotPathTemplate: "{testDir}/{testFilePath}-snapshots/{arg}{ext}",
});

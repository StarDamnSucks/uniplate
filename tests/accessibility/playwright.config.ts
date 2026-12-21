import {
  apiWebServer,
  definePlaywrightConfig,
  webWebServer,
} from "../shared/playwright-config";

export default definePlaywrightConfig({
  timeout: 60_000,
  retries: 1,
  // 重试后通过也视为失败，避免 axe 偶发违规被静默吞掉
  failOnFlakyTests: true,
  expect: {
    timeout: 15_000,
  },
  use: {
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    actionTimeout: 15_000,
  },
  reporter: [
    ["list"],
    ["html", { outputFolder: "../../playwright-report/accessibility" }],
  ],
  // 可访问性套件使用更短的服务启动超时
  webServer: [
    apiWebServer({ timeout: 60_000 }),
    webWebServer({ timeout: 60_000 }),
  ],
});

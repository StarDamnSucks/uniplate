/**
 * @file Web Vitals 性能预算套件配置
 *
 * 与 api-latency 套件不同：这里需要 Web 前端，且必须测生产构建产物。
 * 运行前由根脚本先执行 `pnpm -F admin-web build`，这里用 `vite preview`
 * 提供静态产物并把 /api 代理到测试 API（不测 dev server 的编译开销）。
 */

import {
  apiWebServer,
  definePlaywrightConfig,
} from "../shared/playwright-config";
import {
  E2E_API_URL,
  E2E_WEB_PORT,
  WEB_VITALS_METRICS_TOKEN,
} from "../shared/e2e-env";

/** 生产构建预览服务器（vite preview 的 /api 代理由 vite.config.ts 的 preview.proxy 提供） */
const previewWebServer = {
  command: `node node_modules/vite/bin/vite.js preview --port ${E2E_WEB_PORT} --strictPort`,
  port: E2E_WEB_PORT,
  timeout: 90_000,
  reuseExistingServer: false,
  cwd: "../../apps/admin-web",
  env: {
    VITE_API_PROXY_TARGET: E2E_API_URL,
  },
};

export default definePlaywrightConfig({
  testMatch: /web-vitals\.spec\.ts$/,
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [["list"]],
  use: {
    trace: "retain-on-failure",
  },
  webServer: [
    apiWebServer({
      timeout: 90_000,
      // 仅测试环境启用 /metrics，用于验证生产构建的上报确实进入 Prometheus
      env: {
        METRICS_ENABLED: "true",
        METRICS_TOKEN: WEB_VITALS_METRICS_TOKEN,
      },
    }),
    previewWebServer,
  ],
});

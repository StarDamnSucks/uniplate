import {
  apiWebServer,
  definePlaywrightConfig,
} from "../shared/playwright-config";
import { E2E_API_URL } from "../shared/e2e-env";

export default definePlaywrightConfig({
  timeout: 30_000,
  use: {
    baseURL: E2E_API_URL,
  },
  // 性能套件只启动 API，不启动 Web dev server
  webServer: apiWebServer({
    timeout: 60_000,
    corsOrigin: E2E_API_URL,
  }),
});

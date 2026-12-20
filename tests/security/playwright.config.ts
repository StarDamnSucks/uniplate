import { definePlaywrightConfig } from "../shared/playwright-config";

export default definePlaywrightConfig({
  // 安全套件仅额外声明 JSON 请求头，其余沿用共享默认值
  use: {
    extraHTTPHeaders: {
      Accept: "application/json",
    },
  },
});

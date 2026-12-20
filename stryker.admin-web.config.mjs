/** @file admin-web 变异测试配置（试点文件见 mutate） */
import { baseMutationConfig } from "./stryker.base.mjs";

export default {
  ...baseMutationConfig,
  mutate: ["apps/admin-web/src/lib/refresh-lock.ts"],
  vitest: {
    configFile: "apps/admin-web/vitest.config.ts",
  },
  htmlReporter: { fileName: "reports/mutation/admin-web/index.html" },
  jsonReporter: { fileName: "reports/mutation/admin-web/mutation.json" },
};

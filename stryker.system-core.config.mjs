/** @file system-core 变异测试配置（试点文件见 mutate） */
import { baseMutationConfig } from "./stryker.base.mjs";

export default {
  ...baseMutationConfig,
  mutate: [
    "packages/system-core/src/rbac/data-scope.ts",
    "packages/system-core/src/auth/auth-token.service.ts",
  ],
  vitest: {
    configFile: "packages/system-core/vitest.config.ts",
  },
  htmlReporter: { fileName: "reports/mutation/system-core/index.html" },
  jsonReporter: { fileName: "reports/mutation/system-core/mutation.json" },
};

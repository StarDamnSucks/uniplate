/** @file server-core 变异测试配置（试点文件见 mutate） */
import { baseMutationConfig } from "./stryker.base.mjs";

export default {
  ...baseMutationConfig,
  mutate: [
    "packages/server-core/src/infrastructure/prisma/extensions/audit-fields.extension.ts",
  ],
  vitest: {
    configFile: "packages/server-core/vitest.config.ts",
  },
  htmlReporter: { fileName: "reports/mutation/server-core/index.html" },
  jsonReporter: { fileName: "reports/mutation/server-core/mutation.json" },
};

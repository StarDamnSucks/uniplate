import { defineConfig } from "vitest/config";
import coverageThresholds from "../../coverage-thresholds.json";
import { loadTsconfigAliases } from "../../scripts/lib/tsconfig-aliases.mjs";

export default defineConfig({
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
  test: {
    globals: true,
    environment: "node",
    include: ["test/**/*.test.ts", "test/**/*.controller-spec.ts"],
    exclude: [
      "test/integration/**",
      "node_modules/**",
    ],
    env: {
      NODE_ENV: "test",
      DATABASE_URL: "postgresql://app:test-pass@localhost:5432/uniplate_test",
      JWT_SECRET: "test-secret-key",
    },
    // Nest 测试 App 与模块级 mock 共享状态，文件级并行偶发 401；串行执行更稳定
    fileParallelism: false,
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "json-summary", "html"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: ["src/main.ts"],
      thresholds: coverageThresholds["admin-api"],
    },
  },
  resolve: {
    alias: loadTsconfigAliases(new URL("./tsconfig.json", import.meta.url)),
  },
});

import { defineConfig } from "vitest/config";
import coverageThresholds from "../../coverage-thresholds.json";

export default defineConfig({
  test: {
    globals: true,
    environment: "node",
    include: ["src/**/__tests__/**/*.test.ts"],
    setupFiles: ["./vitest.setup.ts"],
    env: { JWT_SECRET: "test-secret-key" },
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "json-summary", "html"],
      reportsDirectory: "coverage",
      include: ["src/**/*.ts"],
      exclude: [
        "src/**/__tests__/**",
        "src/index.ts",
        "src/**/dto/*-response.dto.ts",
      ],
      thresholds: coverageThresholds["system-core"],
    },
  },
});

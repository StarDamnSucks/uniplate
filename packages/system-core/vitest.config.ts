import { defineConfig } from "vitest/config";
import coverageThresholds from "../../coverage-thresholds.json";

export default defineConfig({
  // 固定以本包目录为根：从仓库根通过 --config 引用时也能正确解析 setupFiles 与 include
  root: import.meta.dirname,
  // Vite 8.1+ 默认用 Oxc 转换，默认 target 会保留 legacy 装饰器语法，
  // 而 Node 运行时无法解析装饰器；这里显式开启 legacy 装饰器与元数据发射。
  oxc: { decorator: { legacy: true, emitDecoratorMetadata: true } },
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

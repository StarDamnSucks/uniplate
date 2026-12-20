import fs from "node:fs";
import path from "path";
import { defineConfig } from "vitest/config";
import coverageThresholds from "../../coverage-thresholds.json" with { type: "json" };
import { loadTsconfigAliases } from "../../scripts/lib/tsconfig-aliases.mjs";

const uiDir = path.resolve(import.meta.dirname, "src/components/ui");
/**
 * 覆盖率排除的 UI 基础组件（显式清单）
 *
 * 之前按目录「自动排除」`components/ui/*.tsx`：新增任何 UI 组件都会
 * 无条件免检，即使它含真实交互（sheet/dropdown/sidebar 等）。
 * 改为显式清单后，新组件默认进入统计；确实只是纯展示封装时，
 * 才手动加到这里并说明原因。
 */
const UI_COVERAGE_EXCLUDES = new Set([
  "avatar.tsx", // 纯样式封装
  "badge.tsx", // 纯样式封装
  "breadcrumb.tsx", // 纯样式封装
  "button.tsx", // 纯样式封装
  "card.tsx", // 纯样式封装
  "checkbox.tsx", // Radix 透传，无自有分支
  "collapsible.tsx", // Radix 透传
  "command.tsx", // 由页面级用例间接覆盖
  "field.tsx", // 表单排版封装
  "input.tsx", // 纯样式封装
  "input-group.tsx", // 纯样式封装
  "label.tsx", // 纯样式封装
  "popover.tsx", // Radix 透传
  "separator.tsx", // 纯样式封装
  "skeleton.tsx", // 纯样式封装
  "spinner.tsx", // 纯样式封装
  "sonner.tsx", // 纯样式封装
  "switch.tsx", // Radix 透传
  "table.tsx", // 纯样式封装
  "textarea.tsx", // 纯样式封装
  "tooltip.tsx", // Radix 透传
]);

const uiCoverageExcludes = fs.existsSync(uiDir)
  ? fs
      .readdirSync(uiDir)
      .filter((file) => file.endsWith(".tsx") && UI_COVERAGE_EXCLUDES.has(file))
      .map((file) => `src/components/ui/${file}`)
  : [];

export default defineConfig({
  // 固定以本包目录为根：从仓库根通过 --config 引用时也能正确解析 setupFiles 与 include
  root: import.meta.dirname,
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}", "test/**/*.test.{ts,tsx}"],
    pool: "forks",
    execArgv: ["--disable-warning=ExperimentalWarning"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "json-summary", "html"],
      reportsDirectory: "coverage",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/main.ts",
        "src/vite-env.d.ts",
        "src/**/*.d.ts",
        ...uiCoverageExcludes,
      ],
      thresholds: coverageThresholds["admin-web"],
    },
  },
  resolve: {
    alias: loadTsconfigAliases(new URL("./tsconfig.json", import.meta.url)),
  },
});

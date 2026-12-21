import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

// 基础配置提供 TypeScript parser/plugin；类型感知规则仅作用于 TS 源文件，
// 避免 .mjs 脚本因未纳入 tsconfig 被 projectService 判为解析失败。
const [tseslintBase, ...tseslintTypeChecked] = tseslint.configs.recommendedTypeChecked;
const tsFiles = ["**/*.ts", "**/*.tsx"];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "**/coverage-integration/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "**/.turbo/**",
      "**/.worktrees/**",
      "**/.dsh-worktrees/**",
      "apps/admin-web/src/components/ui/**",
      "!apps/admin-web/src/components/ui/dialog.tsx",
      "!apps/admin-web/src/components/ui/select.tsx",
    ],
  },
  js.configs.recommended,
  tseslintBase,
  ...tseslintTypeChecked.map((config) => ({ ...config, files: tsFiles })),
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: {
      "no-undef": "off",
      "no-empty": "off",
      "no-console": "off",
      "no-useless-assignment": "off",
      "preserve-caught-error": "off",
    },
  },
  {
    files: tsFiles,
    languageOptions: {
      parserOptions: {
        // 显式列出覆盖测试源码与独立配置文件的 tsconfig；
        // projectService 只会命中最近的 tsconfig.json（其中排除了 __tests__）。
        project: [
          "./apps/admin-api/tsconfig.typecheck.json",
          "./apps/admin-web/tsconfig.json",
          "./packages/contracts/tsconfig.json",
          "./packages/database/tsconfig.json",
          "./packages/server-core/tsconfig.typecheck.json",
          "./packages/system-core/tsconfig.typecheck.json",
          "./tests/tsconfig.json",
          "./tsconfig.eslint.json",
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/ban-ts-comment": "warn",
      "@typescript-eslint/no-this-alias": "off",
      "@typescript-eslint/no-empty-object-type": [
        "error",
        { allowObjectTypes: "always" },
      ],
    },
  },
  {
    files: ["apps/admin-web/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    files: [
      "**/*.test.ts",
      "**/*.test.tsx",
      "**/__tests__/**/*.ts",
      "**/__tests__/**/*.tsx",
      "apps/admin-api/test/**/*.ts",
      "tests/**/*.ts",
    ],
    rules: {
      // 测试大量使用部分 mock 与 any 构造非法输入，放宽类型安全类规则；
      // 异步正确性（floating/misused promises）与错误构造规则仍然生效。
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/unbound-method": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
);

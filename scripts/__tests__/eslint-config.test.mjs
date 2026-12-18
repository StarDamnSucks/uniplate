/**
 * @file ESLint 根配置回归测试
 *
 * 目的：本地 worktree 目录不能被 ESLint 扫描，parser 也必须显式以仓库根解析 tsconfig，
 * 避免嵌套 worktree 的 tsconfig.json 触发 tsconfigRootDir 歧义。
 */
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import eslintConfig from "../../eslint.config.mjs";

test("ESLint 忽略 .worktrees 与 .dsh-worktrees 本地 worktree 目录", () => {
  const ignores =
    eslintConfig.find((config) => Array.isArray(config.ignores))?.ignores ?? [];
  assert.ok(ignores.includes("**/.worktrees/**"));
  assert.ok(ignores.includes("**/.dsh-worktrees/**"));
});

test("ESLint parser 显式设置 tsconfigRootDir 为仓库根", () => {
  const configs = eslintConfig.filter(
    (config) =>
      config.languageOptions?.parserOptions?.tsconfigRootDir !== undefined,
  );
  assert.ok(configs.length > 0, "缺少 parserOptions.tsconfigRootDir");
  for (const config of configs) {
    assert.equal(
      config.languageOptions.parserOptions.tsconfigRootDir,
      path.resolve(import.meta.dirname, "../.."),
    );
  }
});

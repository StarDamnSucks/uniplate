/**
 * @file Tailwind v4 显式源码扫描范围回归测试
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const webDir = path.join(repoRoot, "apps/admin-web");
const cssPath = path.join(webDir, "src/globals.css");
const require = createRequire(path.join(webDir, "package.json"));
const postcss = require("postcss");
const tailwindcss = require("@tailwindcss/postcss");

test("Tailwind 只扫描入口 HTML 与生产源码，不扫描 test 目录", async () => {
  const result = await postcss([tailwindcss()]).process(
    readFileSync(cssPath, "utf8"),
    { from: cssPath },
  );

  // 入口 HTML 与生产源码中的 class 必须继续被提取
  assert.match(result.css, /\.min-h-dvh/);
  assert.match(result.css, /\.bg-primary/);
  // apps/admin-web/test/tailwind-source-probe.ts 中的探针 class 不应进入产物
  assert.doesNotMatch(result.css, /\.bg-\\\[\\#0f1e2d\\\]/);
});

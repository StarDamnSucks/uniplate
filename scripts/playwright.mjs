#!/usr/bin/env node
/**
 * @file 使用项目内浏览器缓存的 Playwright CLI
 *
 * 与直接 `pnpm exec playwright` 的区别：安装时强制写入项目内缓存，
 * 运行时在项目内缓存存在时优先使用它（见 lib/playwright-browsers.mjs）。
 *
 * 用法：
 *   node scripts/playwright.mjs install chromium
 *   node scripts/playwright.mjs test --config=tests/e2e/playwright.config.ts
 */
import { spawnSync } from "node:child_process";

import { withBrowsersPath } from "./lib/playwright-browsers.mjs";

const args = process.argv.slice(2);
const result = spawnSync(
  process.platform === "win32" ? "pnpm.cmd" : "pnpm",
  ["exec", "playwright", ...args],
  {
    env: withBrowsersPath(process.env, {
      // install 时缓存目录可能还不存在，必须强制指向项目内路径
      forceLocal: args[0] === "install",
    }),
    stdio: "inherit",
  },
);

if (result.error) throw result.error;
process.exit(result.status ?? 1);

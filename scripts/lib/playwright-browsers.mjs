/**
 * @file 项目内 Playwright 浏览器缓存路径
 *
 * 本仓库的 Playwright 版本固定，所需浏览器 revision 与全局缓存里其他项目
 * 安装的版本经常不一致（Playwright 按精确 revision 匹配，不会复用更新版本）；
 * 受限环境还无法写默认缓存目录。
 *
 * 约定：`pnpm test:e2e:install` 把浏览器装到项目内
 * `playwright/.cache/ms-playwright`（已被 .gitignore 忽略），运行 E2E 的脚本
 * 在缓存存在时优先使用它，否则回退 Playwright 默认逻辑，不改变现有开发者的
 * 使用方式。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 仓库根目录 */
export const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** 项目内浏览器缓存目录 */
export const LOCAL_BROWSERS_PATH = path.join(
  REPO_ROOT,
  "playwright",
  ".cache",
  "ms-playwright",
);

/**
 * 纯函数：选择本次调用应使用的浏览器缓存路径
 *
 * @param {{ envPath?: string, forceLocal?: boolean, localExists?: boolean }} options
 * @returns {string | undefined} `undefined` 表示沿用 Playwright 默认缓存
 */
export function pickBrowsersPath({
  envPath,
  forceLocal = false,
  localExists = false,
}) {
  // 调用方显式指定时优先，便于临时切换到全局缓存或 CI 挂载目录
  if (envPath) return envPath;
  return forceLocal || localExists ? LOCAL_BROWSERS_PATH : undefined;
}

/**
 * 解析本次调用应使用的 `PLAYWRIGHT_BROWSERS_PATH`
 *
 * @param {{ forceLocal?: boolean }} [options] - `forceLocal` 用于安装：目录还不存在时也返回项目路径
 * @returns {string | undefined} `undefined` 表示沿用 Playwright 默认缓存
 */
export function resolveBrowsersPath({ forceLocal = false } = {}) {
  return pickBrowsersPath({
    envPath: process.env.PLAYWRIGHT_BROWSERS_PATH,
    forceLocal,
    localExists: fs.existsSync(LOCAL_BROWSERS_PATH),
  });
}

/**
 * 构造带浏览器路径的子进程环境
 *
 * @param {NodeJS.ProcessEnv} [env] - 基础环境，默认 `process.env`
 * @param {{ forceLocal?: boolean }} [options] - 同 {@link resolveBrowsersPath}
 * @returns {NodeJS.ProcessEnv} 新的环境对象（不修改入参）
 */
export function withBrowsersPath(env = process.env, options) {
  const browsersPath = resolveBrowsersPath(options);
  return browsersPath
    ? { ...env, PLAYWRIGHT_BROWSERS_PATH: browsersPath }
    : { ...env };
}

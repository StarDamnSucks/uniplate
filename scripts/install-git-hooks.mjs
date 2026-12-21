#!/usr/bin/env node
/**
 * @file 安装仓库自带 Git 钩子（由根 `prepare` 生命周期在 `pnpm install` 后调用）。
 *
 * - 只在存在 `.git` 的仓库内执行；Docker 构建、发布包解压等场景静默跳过。
 * - `core.hooksPath` 已有值时保留原配置，不覆盖 husky 等用户设置。
 * - 任何 git 失败只告警，不让依赖安装失败。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { isMainModule } from "./lib/repo.mjs";

/** 仓库自带钩子目录（相对仓库根） */
export const HOOKS_PATH = ".githooks";

/**
 * 读取一个 git 配置项的最后生效值
 *
 * 未设置或 git 不可用时返回空串；读取范围与 git 一致（含 global/system）。
 *
 * @param {string} root - 仓库根目录
 * @param {string} key - 配置键，如 `core.hooksPath`
 * @returns {string} 配置值，未设置时为空串
 */
export function readGitConfig(root, key) {
  try {
    return execFileSync("git", ["config", "--get", key], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

/**
 * 按需把 `core.hooksPath` 指向仓库自带钩子目录
 *
 * @param {string} root - 仓库根目录
 * @returns {{ status: "not-a-git-repo" | "already-enabled" | "kept-existing" | "installed" | "failed", hooksPath?: string }}
 *   `hooksPath` 仅在已有配置被保留时返回
 */
export function installGitHooks(root) {
  if (!fs.existsSync(path.join(root, ".git"))) {
    return { status: "not-a-git-repo" };
  }

  const existing = readGitConfig(root, "core.hooksPath");
  if (existing === HOOKS_PATH) return { status: "already-enabled" };
  if (existing) return { status: "kept-existing", hooksPath: existing };

  try {
    execFileSync("git", ["config", "core.hooksPath", HOOKS_PATH], {
      cwd: root,
      stdio: "ignore",
    });
    return { status: "installed" };
  } catch {
    return { status: "failed" };
  }
}

if (isMainModule(import.meta.url)) {
  const result = installGitHooks(process.cwd());
  switch (result.status) {
    case "installed":
      console.log(`[prepare] 已启用 Git 钩子：core.hooksPath=${HOOKS_PATH}`);
      break;
    case "kept-existing":
      console.log(
        `[prepare] 已存在 core.hooksPath=${result.hooksPath}，保留现有配置；` +
          `如需启用本仓库钩子请执行 git config core.hooksPath ${HOOKS_PATH}`,
      );
      break;
    case "failed":
      console.warn(
        `[prepare] 无法设置 core.hooksPath，已跳过；可手动执行 git config core.hooksPath ${HOOKS_PATH}`,
      );
      break;
    default:
      // 非 Git 仓库或已启用：保持静默，避免污染 CI / Docker 构建日志。
      break;
  }
}

#!/usr/bin/env node
/**
 * @file DI 关键依赖单副本检查
 *
 * 背景：pnpm 的 peer 后缀是**嵌套传递**的
 * （`@nestjs/core` → peer `@nestjs/platform-express` → peer `@nestjs/common`）。
 * 依赖图里任意一环出现两种 peer 写法，`@nestjs/core` 就会在 `.pnpm` 下分裂成
 * 两个物理副本；Nest 的 DI 用类对象本身当 token，两个副本会让
 * 「Nest can't resolve dependencies of the ResponseTransformInterceptor (?)」
 * 这类错误在单测/E2E 中成片出现。
 *
 * 典型触发：
 * - 下游 fork 对 `pnpm-lock.yaml` 做文本合并（生成的依赖图被逐 hunk 取并集）；
 * - 本地先改 `package.json` 再 install，或切分支后残留旧 `node_modules`；
 * - 新增 devDependency 引入第二份 `supports-color`，让 `debug@4.4.3` 多出
 *   一种 `debug@4.4.3(supports-color@10.2.2)` 身份。
 *
 * 因此这里不针对某个包打补丁，而是断言关键包在全仓只解析到一个物理路径。
 * 不依赖 pnpm，直接用 Node 的模块解析 + realpath，`pnpm install` 之后即可运行。
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/**
 * 必须单副本的包
 *
 * 这些包互为 peer（core/common/platform-express/testing），任意一个分裂都会
 * 让 DI token 不匹配；jwt/throttler 依赖 core 的注入器，同理。
 */
export const SINGLETON_TARGETS = [
  "@nestjs/core",
  "@nestjs/common",
  "@nestjs/platform-express",
  "@nestjs/testing",
  "@nestjs/jwt",
  "@nestjs/throttler",
];

/**
 * 从模块解析结果反推包的物理根目录
 *
 * pnpm 的 realpath 形如
 * `node_modules/.pnpm/@nestjs+core@11.2.8_<hash>/node_modules/@nestjs/core/dist/index.js`，
 * 以 `/node_modules/<name>/` 最后一次出现的位置截断，避免把 `.pnpm` 目录名里的
 * `@nestjs+core` 误当成包名。
 *
 * @param {string} resolvedPath - 已 realpath 的模块入口路径
 * @param {string} packageName - 包名（如 `@nestjs/core`）
 * @returns {string | null} 归一化后的包根目录；无法识别时返回 null
 */
export function packageRootFromResolvedPath(resolvedPath, packageName) {
  if (!resolvedPath || !packageName) return null;
  const normalized = resolvedPath.split(path.sep).join("/");
  const marker = `/node_modules/${packageName}/`;
  const index = normalized.lastIndexOf(marker);
  if (index < 0) return null;
  return normalized.slice(0, index + marker.length - 1);
}

/**
 * 按包名分组，找出解析到多个物理路径的目标
 *
 * @param {Array<{ name: string, origin: string, root: string }>} entries
 * @returns {Array<{ name: string, roots: Array<{ root: string, origins: string[] }> }>}
 *          只返回副本数 > 1 的条目
 */
export function findDuplicatePackages(entries) {
  const failures = [];
  for (const name of SINGLETON_TARGETS) {
    const byRoot = new Map();
    for (const entry of entries) {
      if (entry.name !== name) continue;
      const origins = byRoot.get(entry.root) ?? [];
      if (!origins.includes(entry.origin)) origins.push(entry.origin);
      byRoot.set(entry.root, origins);
    }
    if (byRoot.size > 1) {
      failures.push({
        name,
        roots: [...byRoot.entries()].map(([root, origins]) => ({
          root,
          origins,
        })),
      });
    }
  }
  return failures;
}

/**
 * 依赖已安装却解析到 0 个目标时失败，区分「没装依赖」与「扫描错误」。
 *
 * @param {unknown[]} entries - 解析结果
 * @param {boolean} hasNodeModules - 仓库根是否存在 node_modules
 */
export function assertResolutionNotEmpty(entries, hasNodeModules) {
  if (entries.length === 0 && hasNodeModules) {
    throw new Error(
      "解析到 0 个 Nest 依赖，但 node_modules 存在；请检查执行目录与依赖安装。",
    );
  }
}

/**
 * 依赖已安装时，6 个关键包都必须至少解析到一次。
 *
 * 只挡住「0 个」不够：局部安装或某个包 node_modules 损坏时，
 * 门禁会打印「1 个 DI 关键包均为单副本」并放行。
 *
 * @param {Array<{ name: string }>} entries
 * @param {boolean} hasNodeModules
 */
export function assertAllTargetsResolved(entries, hasNodeModules) {
  if (!hasNodeModules) return;
  const resolved = new Set(entries.map((entry) => entry.name));
  const missing = SINGLETON_TARGETS.filter((name) => !resolved.has(name));
  if (missing.length > 0) {
    throw new Error(
      `以下 DI 关键包未解析到：${missing.join("、")}；请检查依赖安装。`,
    );
  }
}

/** 列出 workspace 内所有包的目录（与 pnpm-workspace.yaml 的 apps/*、packages/* 对齐） */
function listWorkspacePackages(root) {
  const dirs = [];
  for (const group of ["apps", "packages"]) {
    const base = path.join(root, group);
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(base, entry.name);
      if (fs.existsSync(path.join(dir, "package.json"))) dirs.push(dir);
    }
  }
  return dirs;
}

/** 从每个 workspace 包出发解析目标包，收集物理路径 */
function collectResolutions(root) {
  const entries = [];
  for (const dir of listWorkspacePackages(root)) {
    let requireFrom;
    try {
      requireFrom = createRequire(path.join(dir, "package.json"));
    } catch {
      continue;
    }
    for (const name of SINGLETON_TARGETS) {
      let resolved;
      try {
        resolved = requireFrom.resolve(name);
      } catch {
        // 该包不依赖此目标，跳过
        continue;
      }
      let real = resolved;
      try {
        real = fs.realpathSync(resolved);
      } catch {
        // realpath 失败时退回原路径（至少能暴露不同目录）
      }
      const pkgRoot = packageRootFromResolvedPath(real, name);
      if (!pkgRoot) continue;
      entries.push({ name, origin: path.relative(root, dir), root: pkgRoot });
    }
  }
  return entries;
}

function run() {
  const root = repoRoot();
  const entries = collectResolutions(root);
  const hasNodeModules = fs.existsSync(path.join(root, "node_modules"));
  assertResolutionNotEmpty(entries, hasNodeModules);
  assertAllTargetsResolved(entries, hasNodeModules);

  if (entries.length === 0) {
    // 未安装依赖（如刚 clone）时不做判断，避免把「没装」误报成「重复」
    console.log("… 未解析到任何 Nest 依赖，跳过单副本检查（请先 pnpm install）");
    return 0;
  }

  const failures = findDuplicatePackages(entries);
  const checked = SINGLETON_TARGETS.filter((name) =>
    entries.some((entry) => entry.name === name),
  );

  if (failures.length === 0) {
    console.log(`✔ ${checked.length} 个 DI 关键包均为单副本：${checked.join("、")}`);
    return 0;
  }

  for (const failure of failures) {
    console.error(`✖ ${failure.name} 解析到 ${failure.roots.length} 个物理副本：`);
    for (const item of failure.roots) {
      console.error(`   - ${item.root}`);
      console.error(`     引用者：${item.origins.join("、")}`);
    }
  }
  console.error(
    "\n修复：pnpm install --no-frozen-lockfile && pnpm dedupe，" +
      "然后跑 pnpm install --frozen-lockfile 确认可复现。" +
      "\n若是 fork 合并 lockfile 导致，请勿逐 hunk 合并：取一边整份 lockfile 后重新解析。",
  );
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(run());
}

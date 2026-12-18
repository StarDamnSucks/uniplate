#!/usr/bin/env node
/**
 * @file 工作区包源码级 exports 门禁
 *
 * 背景：#156 评估了「改为 dist 制品 exports」，结论是保持源码级工作区：
 * 这些包是内部私有包，由 apps 的 esbuild / Vite 与 Node 开发/测试链直接消费
 * `src/index.ts`，不独立发布，也不生成包级 dist。
 *
 * 为防止后续无意间把部分字段切到 dist，导致 dev、测试、构建与运行时解析不一致，
 * 这里断言三个包入口字段一致，默认只暴露根入口与 package.json；
 * `@uniplate/contracts` 额外暴露源码级 client/server 子路径（#155）。
 * 决策与代价记录在 CONTRIBUTING.md 与 README.md。
 */
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/** 采用源码级 exports 的内部工作区包 */
export const SOURCE_WORKSPACE_PACKAGES = [
  { dir: "packages/contracts", name: "@uniplate/contracts" },
  { dir: "packages/server-core", name: "@uniplate/server-core" },
  { dir: "packages/system-core", name: "@uniplate/system-core" },
];

/** 允许在源码级工作区内显式暴露的隔离入口（仍直接指向 src） */
export const SOURCE_SUBPATH_EXPORTS = {
  "@uniplate/contracts": {
    "./client": "./src/client.ts",
    "./server": "./src/server.ts",
  },
};

const SOURCE_ENTRY = "./src/index.ts";
const NO_BUILD_SCRIPT = "echo no-build";

/**
 * 将字段值格式化为错误信息里的可读文本
 *
 * @param {unknown} value - 字段值
 * @returns {string} 可读文本
 */
function describe(value) {
  return value === undefined ? "缺失" : JSON.stringify(value);
}

/**
 * 校验单个源码包的 package.json 是否符合源码级 exports 约定
 *
 * @param {unknown} pkg - 已解析的 package.json
 * @param {string} expectedName - 期望的包名
 * @returns {string[]} 发现的问题；空数组表示通过
 */
export function findSourceExportIssues(pkg, expectedName) {
  if (pkg === null || typeof pkg !== "object" || Array.isArray(pkg)) {
    return ["package.json 顶层必须是对象"];
  }

  const issues = [];
  const pkgRecord = /** @type {Record<string, unknown>} */ (pkg);

  if (pkgRecord.name !== expectedName) {
    issues.push(`name 必须是 ${expectedName}（当前 ${describe(pkgRecord.name)}）`);
  }
  if (pkgRecord.private !== true) {
    issues.push("必须保持 private: true（内部源码包，不发布 npm）");
  }

  for (const field of ["main", "types"]) {
    if (pkgRecord[field] !== SOURCE_ENTRY) {
      issues.push(`${field} 必须指向 ${SOURCE_ENTRY}（当前 ${describe(pkgRecord[field])}）`);
    }
  }

  const exportsField = pkgRecord.exports;
  if (
    exportsField === null ||
    typeof exportsField !== "object" ||
    Array.isArray(exportsField)
  ) {
    issues.push(`exports 只允许 "." 与 "./package.json"（当前 ${describe(exportsField)}）`);
  } else {
    const exportsRecord = /** @type {Record<string, unknown>} */ (exportsField);
    const allowedSubpaths = SOURCE_SUBPATH_EXPORTS[expectedName] ?? {};
    const allowedKeys = [".", ...Object.keys(allowedSubpaths), "./package.json"].sort();
    const exportKeys = Object.keys(exportsRecord).sort();
    if (exportKeys.some((key) => !allowedKeys.includes(key))) {
      issues.push(`exports 只允许 ${describe(allowedKeys)}（当前 ${describe(exportKeys)}）`);
    }
    if (exportsRecord["./package.json"] !== "./package.json") {
      issues.push('exports["./package.json"] 必须指向 "./package.json"');
    }

    const rootExport = exportsRecord["."];
    if (
      rootExport === null ||
      typeof rootExport !== "object" ||
      Array.isArray(rootExport)
    ) {
      issues.push(`exports["."] 必须是包含 types 与 default 的条件对象（当前 ${describe(rootExport)}）`);
    } else {
      const rootRecord = /** @type {Record<string, unknown>} */ (rootExport);
      const conditionKeys = Object.keys(rootRecord).sort();
      if (
        conditionKeys.length !== 2 ||
        conditionKeys[0] !== "default" ||
        conditionKeys[1] !== "types"
      ) {
        issues.push(
          `exports["."] 只允许 types 与 default 两个条件（当前 ${describe(conditionKeys)}）`,
        );
      }
      for (const condition of ["types", "default"]) {
        if (rootRecord[condition] !== SOURCE_ENTRY) {
          issues.push(
            `exports["."].${condition} 必须指向 ${SOURCE_ENTRY}（当前 ${describe(rootRecord[condition])}）`,
          );
        }
      }
    }

    for (const [subpath, expectedSource] of Object.entries(allowedSubpaths)) {
      const subpathExport = exportsRecord[subpath];
      if (subpathExport === undefined) {
        issues.push(`exports["${subpath}"] 缺失（必须指向 ${expectedSource}）`);
        continue;
      }
      if (subpathExport === null || typeof subpathExport !== "object" || Array.isArray(subpathExport)) {
        issues.push(`exports["${subpath}"] 必须是包含 types 与 default 的条件对象（当前 ${describe(subpathExport)}）`);
        continue;
      }
      const subpathRecord = /** @type {Record<string, unknown>} */ (subpathExport);
      const subpathConditionKeys = Object.keys(subpathRecord).sort();
      if (subpathConditionKeys.length !== 2 || subpathConditionKeys[0] !== "default" || subpathConditionKeys[1] !== "types") {
        issues.push(`exports["${subpath}"] 只允许 types 与 default 两个条件（当前 ${describe(subpathConditionKeys)}）`);
      }
      for (const condition of ["types", "default"]) {
        if (subpathRecord[condition] !== expectedSource) {
          issues.push(`exports["${subpath}"].${condition} 必须指向 ${expectedSource}（当前 ${describe(subpathRecord[condition])}）`);
        }
      }
    }
  }

  const scriptsField = pkgRecord.scripts;
  const buildScript =
    scriptsField !== null &&
    typeof scriptsField === "object" &&
    !Array.isArray(scriptsField) &&
    typeof /** @type {Record<string, unknown>} */ (scriptsField).build === "string"
      ? /** @type {{ build: string }} */ (scriptsField).build
      : undefined;
  if (buildScript !== NO_BUILD_SCRIPT) {
    issues.push(
      `scripts.build 必须保持 "${NO_BUILD_SCRIPT}"，不产出包级 dist（当前 ${describe(buildScript)}）`,
    );
  }

  return issues;
}

/**
 * 扫描仓库内三个源码级工作区包，缺失或损坏时 fail-closed
 *
 * @param {string} root - 仓库根目录
 * @returns {{ checked: number, issues: string[] }} 检查数量与问题列表
 */
export function scanSourceWorkspaceExports(root) {
  const issues = [];

  for (const { dir, name } of SOURCE_WORKSPACE_PACKAGES) {
    const packagePath = path.join(root, dir, "package.json");
    if (!fs.existsSync(packagePath)) {
      issues.push(`${dir}/package.json 缺失，无法确认源码级 exports`);
      continue;
    }

    let pkg;
    try {
      pkg = JSON.parse(fs.readFileSync(packagePath, "utf8"));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      issues.push(`${dir}/package.json 无法解析：${reason}`);
      continue;
    }

    for (const issue of findSourceExportIssues(pkg, name)) {
      issues.push(`${dir}/package.json: ${issue}`);
    }

    const entryPath = path.join(root, dir, "src", "index.ts");
    if (!fs.existsSync(entryPath)) {
      issues.push(`${dir}/src/index.ts 缺失，源码级 exports 入口必须存在`);
    }
  }

  return { checked: SOURCE_WORKSPACE_PACKAGES.length, issues };
}

if (isMainModule(import.meta.url)) {
  const { checked, issues } = scanSourceWorkspaceExports(repoRoot());
  if (issues.length > 0) {
    console.error("✖ 工作区包 exports 检查失败（应保持源码级工作区）：");
    for (const issue of issues) console.error(`  ${issue}`);
    console.error(
      "\n如需评估改为 dist 制品 exports，请同步更新构建链、开发/测试消费方式与 CONTRIBUTING.md 的决策记录。",
    );
    process.exit(1);
  }
  console.log(
    `✔ 工作区源码级 exports 一致（${checked} 个包，入口 ${SOURCE_ENTRY}，包级 build no-op）`,
  );
}

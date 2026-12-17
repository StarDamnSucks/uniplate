#!/usr/bin/env node
/**
 * @file 系统领域模块注册一致性检查
 *
 * 扫描 `packages/system-core/src/<domain>/*.module.ts` 下的领域模块，
 * 校验它们同时出现在 `system.module.ts` 的 imports 与 exports 数组中。
 * 只导入不导出会导致消费方无法注入该域 Service；预期路径缺失时直接失败。
 * 同时禁止领域模块使用 `@Global()`：业务依赖必须写在 imports 里，
 * 否则单独复用领域模块时 DI 失败，模块图也看不出真实依赖。
 */
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot, stripComments, walk } from "./lib/repo.mjs";

/**
 * 把字符串字面量替换为等长空白，保留换行
 *
 * 数组解析只关心代码结构，字符串里的 `]`/`imports:` 不应参与括号匹配。
 */
function maskStrings(source) {
  let out = "";
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (quote) {
      if (ch === "\\") {
        out += ch;
        index += 1;
        out += source[index] === "\n" ? "\n" : " ";
        continue;
      }
      if (ch === quote) {
        quote = null;
        out += " ";
        continue;
      }
      out += ch === "\n" ? "\n" : " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      out += " ";
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * 读取源码里某个数组字面量的标识符集合
 *
 * 先剥注释、屏蔽字符串，再按方括号深度截取，支持嵌套数组；找不到返回 null。
 *
 * @param {string} source - 源码
 * @param {string} name - 数组属性名（imports/exports）
 * @returns {Set<string> | null}
 */
export function readArrayFromSource(source, name) {
  const code = maskStrings(stripComments(source));
  const marker = new RegExp(`${name}\\s*:\\s*\\[`).exec(code);
  if (!marker) return null;

  const start = marker.index + marker[0].length - 1;
  let depth = 0;
  for (let index = start; index < code.length; index += 1) {
    if (code[index] === "[") depth += 1;
    else if (code[index] === "]") {
      depth -= 1;
      if (depth === 0) {
        const content = code.slice(start + 1, index);
        return new Set(
          [...content.matchAll(/\b([A-Z]\w*)\b/g)].map((match) => match[1]),
        );
      }
    }
  }
  return null;
}

/**
 * 判断源码是否给模块加了 `@Global()` 装饰器（忽略注释）
 *
 * @param {string} source - 模块源码
 * @returns {boolean}
 */
export function hasGlobalDecorator(source) {
  return /@Global\s*\(\s*\)/.test(stripComments(source));
}

/**
 * 计算领域模块注册问题
 *
 * @param {Set<string>} found - 源码里的领域模块
 * @param {Set<string>} imported - SystemModule.imports
 * @param {Set<string>} exported - SystemModule.exports
 * @param {Set<string>} localImportNames - 本包相对导入的模块名
 * @returns {{ missingImports: string[], missingExports: string[], dangling: string[] }}
 */
export function findModuleIssues(found, imported, exported, localImportNames) {
  return {
    missingImports: [...found].filter((name) => !imported.has(name)),
    missingExports: [...found].filter((name) => !exported.has(name)),
    dangling: [...imported, ...exported].filter(
      (name) => localImportNames.has(name) && !found.has(name),
    ),
  };
}

function run() {
  const root = repoRoot();
  const src = path.join(root, "packages/system-core/src");
  const aggregator = path.join(src, "system.module.ts");

  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    console.error(`✖ 预期目录不存在：${path.relative(root, src)}`);
    return 1;
  }
  if (!fs.existsSync(aggregator)) {
    console.error(`✖ 预期文件不存在：${path.relative(root, aggregator)}`);
    return 1;
  }

  const found = new Set();
  const globalModules = [];
  for (const file of walk(src, {
    skip: new Set(["node_modules", "__tests__", "dist", "coverage"]),
  })) {
    if (!file.endsWith(".module.ts") || file === aggregator) continue;
    const source = fs.readFileSync(file, "utf8");
    for (const match of source.matchAll(
      /^[ \t]*export\s+class\s+(\w+Module)\b/gm,
    )) {
      found.add(match[1]);
    }
    if (hasGlobalDecorator(source)) {
      globalModules.push(path.relative(root, file));
    }
  }

  if (found.size === 0) {
    console.error("✖ 未发现任何领域模块，检查逻辑可能已失效");
    return 1;
  }

  const aggregatorSrc = fs.readFileSync(aggregator, "utf8");
  const imported = readArrayFromSource(aggregatorSrc, "imports");
  const exported = readArrayFromSource(aggregatorSrc, "exports");
  if (!imported || !exported) {
    console.error("✖ system.module.ts 未找到 imports/exports 数组");
    return 1;
  }

  // 仅校验本包相对导入的模块（外部包如 ServerCoreModule 不参与悬空判断）
  const localImportNames = new Set(
    [...aggregatorSrc.matchAll(/import\s*\{([^}]+)\}\s*from\s*"\.\/[^"]+"/g)]
      .flatMap((match) => match[1].split(","))
      .map((name) => name.trim()),
  );

  const { missingImports, missingExports, dangling } = findModuleIssues(
    found,
    imported,
    exported,
    localImportNames,
  );

  if (globalModules.length) {
    console.error(
      "领域模块不得使用 @Global()（请在 imports/exports 中显式声明依赖）：",
      globalModules,
    );
  }

  if (missingImports.length || missingExports.length || dangling.length) {
    if (missingImports.length)
      console.error("未在 imports 注册：", missingImports);
    if (missingExports.length)
      console.error("未在 exports 导出：", missingExports);
    if (dangling.length) console.error("悬空模块引用：", dangling);
    return 1;
  }
  if (globalModules.length) return 1;
  console.log(`✔ 系统领域模块注册一致（${found.size} 个，无 @Global）`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(run());
}

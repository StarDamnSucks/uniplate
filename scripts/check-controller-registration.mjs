#!/usr/bin/env node
/**
 * @file 控制器注册一致性检查
 *
 * 扫描 admin-api 下所有 `*.controller.ts` 中的 `@Controller` 类，
 * 与 `controllers.module.ts` 的 controllers 数组比对。
 * 预期路径缺失时直接失败（fail closed）。
 */
import fs from "node:fs";
import path from "node:path";

import ts from "typescript";

import { isMainModule, repoRoot, stripComments, walk } from "./lib/repo.mjs";

/**
 * 提取源码里带 `@Controller` 装饰器的类名
 *
 * 用 TypeScript AST，避免「从 @Controller 起找下一个 export class」串到
 * 后面的 DTO，也能识别 `class X {}` + `export { X }` 的写法。
 *
 * @param {string} source - 源码
 * @param {string} [fileName] - 用于选择解析模式
 * @returns {Set<string>}
 */
export function extractControllerClasses(
  source,
  fileName = "controller.ts",
) {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const found = new Set();

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (ts.isClassDeclaration(node) && node.name) {
      const decorators = ts.canHaveDecorators(node)
        ? ts.getDecorators(node) ?? []
        : [];
      const hasController = decorators.some((decorator) => {
        const expression = decorator.expression;
        if (ts.isCallExpression(expression)) {
          return (
            ts.isIdentifier(expression.expression) &&
            expression.expression.text === "Controller"
          );
        }
        return (
          ts.isIdentifier(expression) && expression.text === "Controller"
        );
      });
      if (hasController) found.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

/**
 * 计算未注册/悬空控制器
 *
 * @param {Set<string>} found - 源码里的控制器类名
 * @param {Iterable<string>} registered - `controllers.module.ts` 里注册的类名（保留重复）
 * @returns {{ missing: string[], dangling: string[], duplicates: string[] }}
 */
export function findRegistrationIssues(found, registered) {
  const list = [...registered];
  const registeredSet = new Set(list);
  const seen = new Set();
  const duplicates = [];
  for (const name of list) {
    if (seen.has(name) && !duplicates.includes(name)) duplicates.push(name);
    seen.add(name);
  }
  return {
    missing: [...found].filter((name) => !registeredSet.has(name)),
    // 注册数组里只应出现真实的 @Controller 类；不按后缀猜，改名后的残留也要报
    dangling: [...registeredSet].filter((name) => !found.has(name)),
    duplicates,
  };
}

function run() {
  const root = repoRoot();
  const src = path.join(root, "apps/admin-api/src");
  const moduleFile = path.join(src, "controllers.module.ts");

  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    console.error(`✖ 预期目录不存在：${path.relative(root, src)}`);
    return 1;
  }
  if (!fs.existsSync(moduleFile)) {
    console.error(`✖ 预期文件不存在：${path.relative(root, moduleFile)}`);
    return 1;
  }

  const found = new Set();
  for (const file of walk(src, {
    skip: new Set(["node_modules", "__tests__", "dist", "coverage"]),
  })) {
    if (!file.endsWith(".controller.ts")) continue;
    for (const name of extractControllerClasses(
      fs.readFileSync(file, "utf8"),
    )) {
      found.add(name);
    }
  }

  const moduleSrc = stripComments(fs.readFileSync(moduleFile, "utf8"));
  const block = moduleSrc.match(/controllers\s*:\s*\[([\s\S]*?)\]/);
  if (!block) {
    console.error("✖ controllers.module.ts 未找到 controllers 数组");
    return 1;
  }
  const registered = [...block[1].matchAll(/\b([A-Z]\w+)\b/g)].map(
    (match) => match[1],
  );
  const { missing, dangling, duplicates } = findRegistrationIssues(
    found,
    registered,
  );

  if (missing.length || dangling.length || duplicates.length) {
    if (missing.length) console.error("未注册 controller：", missing);
    if (dangling.length) console.error("悬空 controller：", dangling);
    if (duplicates.length) console.error("重复注册 controller：", duplicates);
    return 1;
  }
  console.log(`✔ 控制器注册一致（${found.size} 个）`);
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(run());
}

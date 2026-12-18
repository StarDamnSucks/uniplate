/**
 * @file 导入边界规则与扫描纯函数
 *
 * 用 TypeScript Compiler API 解析源码，避免手写词法在 JSX、正则、
 * 模板字符串上漏报。规则表只约束「包 → 包」的方向；深路径、包内
 * 自引用、相对路径跨包和 `@packages/*` 死别名单独判定。
 */
import fs from "node:fs";
import path from "node:path";

import ts from "typescript";

import { walk } from "./repo.mjs";

/** 包方向规则 */
export const RULES = [
  {
    from: "packages/server-core",
    forbid: [
      "@uniplate/system-core",
      "@uniplate/database",
      "admin-api",
      "admin-web",
    ],
    code: "forbidden-direction",
    reason: "平台层不得依赖业务层/契约包/应用层",
  },
  {
    from: "packages/database",
    forbid: [
      "@uniplate/server-core",
      "@uniplate/system-core",
      "admin-api",
      "admin-web",
    ],
    code: "forbidden-direction",
    reason: "契约包不得依赖运行时包/应用层",
  },
  {
    from: "packages/contracts",
    forbid: ["@uniplate/*", "admin-api", "admin-web"],
    code: "forbidden-direction",
    reason: "共享契约包不得依赖运行时包/应用层",
  },
  {
    from: "packages/system-core",
    forbid: ["admin-api", "admin-web"],
    code: "forbidden-direction",
    reason: "业务层不得依赖应用层",
  },
  {
    from: "apps/admin-web",
    forbid: ["@uniplate/contracts"],
    allow: ["@uniplate/contracts/client"],
    code: "frontend-contract-entry",
    reason:
      "前端只能 import @uniplate/contracts/client（禁止契约根入口与 server-only 子路径）",
  },
  {
    from: "apps/admin-web",
    forbid: [
      "@uniplate/server-core",
      "@uniplate/system-core",
      "@uniplate/database",
    ],
    code: "frontend-backend-import",
    reason:
      "前端不得 import 后端运行时包（共享契约请用 @uniplate/contracts/client）",
  },
];

/** `@uniplate/{server-core,system-core}/src` 深路径 */
const DEEP_IMPORT = /^@uniplate\/(?:server-core|system-core)\/src(?:\/|$)/;

/** 匹配规则里的 `*` 后缀，并同时匹配包名子路径 */
function matches(pattern, specifier) {
  if (pattern.endsWith("/*")) {
    return specifier.startsWith(pattern.slice(0, -1));
  }
  return specifier === pattern || specifier.startsWith(`${pattern}/`);
}

/** 包名本身或其子路径 */
function isPackageSpecifier(packageName, specifier) {
  return specifier === packageName || specifier.startsWith(`${packageName}/`);
}

/**
 * 提取源码里的模块 specifier
 *
 * 支持 `import ... from`、`import type ... from`、`export ... from`、
 * 副作用 `import "..."`、`require()`、动态 `import()` 与 `import("...")`
 * 类型。注释和普通字符串里的 import 不会被 AST 当成模块声明。
 *
 * @param {string} source - 源码
 * @param {string} [fileName] - 用于选择 TS/TSX 解析模式
 * @returns {Array<{ specifier: string, line: number }>}
 */
export function extractSpecifiers(source, fileName = "source.ts") {
  const scriptKind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  const found = [];

  /** @param {ts.Node} node @param {string} specifier */
  const add = (node, specifier) => {
    const position = node.getStart(sourceFile);
    const line = sourceFile.getLineAndCharacterOfPosition(position).line + 1;
    found.push({ specifier, line, position });
  };

  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      add(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node)) {
      if (
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      ) {
        add(node.argument.literal, node.argument.literal.text);
      }
    } else if (ts.isCallExpression(node)) {
      const isRequire =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      const isDynamicImport =
        node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const firstArgument = node.arguments[0];
      if (
        (isRequire || isDynamicImport) &&
        node.arguments.length === 1 &&
        firstArgument &&
        ts.isStringLiteralLike(firstArgument)
      ) {
        add(firstArgument, firstArgument.text);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return found
    .sort((a, b) => a.position - b.position)
    .map(({ specifier, line }) => ({ specifier, line }));
}

/**
 * 判定单个 specifier 属于哪条规则
 *
 * @returns {string | null} 规则代码或 null
 */
export function classifySpecifier({
  file,
  specifier,
  packageRoot,
  packageName,
}) {
  if (specifier.startsWith("@packages/")) return "legacy-packages-alias";
  if (DEEP_IMPORT.test(specifier)) return "deep-import";
  if (isPackageSpecifier(packageName, specifier)) return "self-import";

  // `@/../...` 与 `@test/../...` 是相对路径的别名写法，等价于跨包穿透
  if (
    (specifier.startsWith("@/") || specifier.startsWith("@test/")) &&
    specifier.includes("..")
  ) {
    return "cross-package-relative";
  }

  const packageDir = packageRoot.split(path.sep).slice(-2).join("/");
  // 同一来源可以有多条规则；`allow` 精确放行例外入口，避免被包名前缀误伤
  for (const rule of RULES.filter((item) => item.from === packageDir)) {
    if (rule.allow?.includes(specifier)) continue;
    if (rule.forbid.some((pattern) => matches(pattern, specifier))) {
      return rule.code;
    }
  }

  if (specifier.startsWith(".")) {
    const resolved = path.resolve(path.dirname(file), specifier);
    const rootWithSep = packageRoot.endsWith(path.sep)
      ? packageRoot
      : `${packageRoot}${path.sep}`;
    if (
      !resolved.startsWith(rootWithSep) &&
      /[\\/](?:packages|apps)[\\/][^\\/]+[\\/]src(?:[\\/]|$)/.test(resolved)
    ) {
      return "cross-package-relative";
    }
  }

  return null;
}

/**
 * 扫描单个源码字符串
 *
 * @returns {Array<{ file: string, line: number, specifier: string, rule: string, reason?: string }>}
 */
export function scanSource({ file, source, packageRoot, packageName }) {
  const violations = [];
  for (const { specifier, line } of extractSpecifiers(source, file)) {
    const rule = classifySpecifier({
      file,
      specifier,
      packageRoot,
      packageName,
    });
    if (rule) {
      violations.push({
        file,
        line,
        specifier,
        rule,
        reason: RULES.find((item) => item.code === rule)?.reason,
      });
    }
  }
  return violations;
}

/** 从文件向上找到最近的 package.json，不越过 apps/ 或 packages/ 边界 */
function findPackage(file, root) {
  const boundaries = new Set([
    root,
    path.join(root, "apps"),
    path.join(root, "packages"),
  ]);
  let dir = path.dirname(file);
  while (!boundaries.has(dir)) {
    const packageJson = path.join(dir, "package.json");
    if (fs.existsSync(packageJson)) {
      const json = JSON.parse(fs.readFileSync(packageJson, "utf8"));
      return { packageRoot: dir, packageName: json.name };
    }
    dir = path.dirname(dir);
  }
  throw new Error(`未找到 package.json：${file}`);
}

/**
 * 扫描 `apps/` 与 `packages/` 下的全部源码
 *
 * @param {string} root - 仓库根
 * @returns {Array<{ file: string, line: number, specifier: string, rule: string, reason?: string }>}
 */
export function scanRepo(root) {
  const violations = [];
  let scanned = 0;

  for (const scope of ["apps", "packages"]) {
    const dir = path.join(root, scope);
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      throw new Error(`预期目录不存在：${scope}`);
    }
    for (const file of walk(dir)) {
      const { packageRoot, packageName } = findPackage(file, root);
      const source = fs.readFileSync(file, "utf8");
      scanned += 1;
      violations.push(
        ...scanSource({ file, source, packageRoot, packageName }),
      );
    }
  }

  if (scanned === 0) {
    throw new Error("扫描面为空：apps/packages 下没有可检查的源码");
  }

  return violations;
}

#!/usr/bin/env node
/**
 * @file 关联表属主检查
 *
 * `sys_user_role` / `sys_role_menu` / `sys_role_dept` 是多对多关联表。
 * 如果任何域都能直接写，删除/授权流程就会出现重复或遗漏的清理逻辑。
 *
 * 规则：关联表的 Prisma 写操作（create/update/delete/upsert/...）以及
 * 原生 SQL 的 INSERT/UPDATE/DELETE 只允许出现在属主服务：
 * - sysUserRole → user/user-role.service.ts
 * - sysRoleMenu / sysRoleDept → role/role-grant.service.ts
 *
 * 测试目录不参与扫描；扫描面为空或属主文件缺失时 fail-closed。
 * 扫描范围仅限 `packages/system-core/src` 的运行时路径：database seed 与
 * integration fixture 属于测试数据装载，不在本门禁职责内。
 * 已知限制：`prisma[model]` / `prisma["sys" + "RoleDept"]` 这类动态属性名，
 * 以及运行时拼接的原生 SQL 无法静态识别；解构、delegate 传参、方括号、
 * 可选链和静态 SQL 字符串都会被拦截。
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

import { isMainModule, repoRoot, stripComments, walk } from "./lib/repo.mjs";

/** 关联表 → 唯一属主文件（仓库相对路径，POSIX 分隔符） */
export const RELATION_OWNERS = {
  sysUserRole: "packages/system-core/src/user/user-role.service.ts",
  sysRoleMenu: "packages/system-core/src/role/role-grant.service.ts",
  sysRoleDept: "packages/system-core/src/role/role-grant.service.ts",
};

/** 原生 SQL 表名 → Prisma 模型 */
const RAW_TABLE_NAMES = {
  sys_user_role: "sysUserRole",
  sys_role_menu: "sysRoleMenu",
  sys_role_dept: "sysRoleDept",
};

/** 关联表 delegate 的只读方法；写方法与未知方法一律拦截（含 *AndReturn） */
const READ_METHODS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "findRaw",
  "aggregate",
  "count",
  "groupBy",
]);

/**
 * 读取静态字符串字面量（含无插值模板）
 *
 * @param {import("typescript").Expression | undefined} node
 * @returns {string | null}
 */
function staticString(node) {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return null;
}

/**
 * 判断对关联表 delegate 的引用是读取还是写/逃逸
 *
 * @param {import("typescript").Expression} node - `tx.sysRoleDept` / `tx["sysRoleDept"]`
 * @returns {string | null} null 表示允许的读取；否则返回方法名或 `delegate-escape`
 */
function classifyRelationReference(node) {
  const parent = node.parent;
  if (!parent) return "delegate-escape";
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    return parent.name.text;
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === node) {
    return staticString(parent.argumentExpression) ?? "delegate-escape";
  }
  return "delegate-escape";
}

/**
 * 找出关联表越权写入
 *
 * 使用 TypeScript AST 识别 delegate 访问、方括号/可选链调用与解构；
 * delegate 作为值传递（`wipe(tx.sysRoleDept)`）会在引用处按逃逸拦截。
 *
 * @param {Array<{file: string, source: string}>} entries - 仓库相对路径 + 源码
 * @returns {Array<{file: string, line: number, model: string, method: string, owner: string}>}
 */
export function findOwnershipViolations(entries) {
  const violations = [];

  for (const entry of entries) {
    const file = entry.file.split(path.sep).join("/");
    const code = stripComments(entry.source);
    const sourceFile = ts.createSourceFile(
      file,
      entry.source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );

    const addViolation = (node, model, method, owner) => {
      const { line } = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile),
      );
      violations.push({ file, line: line + 1, model, method, owner });
    };

    for (const [model, owner] of Object.entries(RELATION_OWNERS)) {
      if (file === owner) continue;

      const visit = (node) => {
        // const { sysRoleDept: rd } = tx / function wipe({ sysRoleDept })
        if (ts.isBindingElement(node)) {
          const key = node.propertyName ?? node.name;
          if (ts.isIdentifier(key) && key.text === model) {
            addViolation(key, model, "destructure", owner);
          }
        }

        // ({ sysRoleDept: rd } = tx)
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isObjectLiteralExpression(node.left)
        ) {
          for (const property of node.left.properties) {
            const name = property.name;
            const text =
              name && (ts.isIdentifier(name) || ts.isStringLiteral(name))
                ? name.text
                : null;
            if (text === model) {
              addViolation(name ?? property, model, "destructure", owner);
            }
          }
        }

        // tx.sysRoleDept / tx["sysRoleDept"]
        const isRelationReference =
          (ts.isPropertyAccessExpression(node) && node.name.text === model) ||
          (ts.isElementAccessExpression(node) &&
            staticString(node.argumentExpression) === model);
        if (isRelationReference) {
          const method = classifyRelationReference(node);
          if (method && !READ_METHODS.has(method)) {
            addViolation(node, model, method, owner);
          }
        }

        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }

    for (const [table, model] of Object.entries(RAW_TABLE_NAMES)) {
      const owner = RELATION_OWNERS[model];
      if (file === owner) continue;

      const rawWrite = new RegExp(
        `\\b(?:INSERT\\s+INTO|UPDATE|DELETE\\s+FROM|TRUNCATE(?:\\s+TABLE)?|COPY)\\s+(?:ONLY\\s+)?(?:["'\\w]+\\.)?["']?${table}["']?(?![\\w])`,
        "gi",
      );
      for (const match of code.matchAll(rawWrite)) {
        violations.push({
          file,
          line: code.slice(0, match.index).split("\n").length,
          model: `${table} (raw SQL)`,
          method: match[0].split(/\s+/)[0].toUpperCase(),
          owner,
        });
      }
    }
  }

  return violations;
}

function run() {
  const root = repoRoot();
  const src = path.join(root, "packages/system-core/src");

  if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) {
    console.error(`✖ 预期目录不存在：${path.relative(root, src)}`);
    return 1;
  }

  for (const owner of new Set(Object.values(RELATION_OWNERS))) {
    if (!fs.existsSync(path.join(root, owner))) {
      console.error(`✖ 属主文件不存在：${owner}`);
      return 1;
    }
  }

  const files = walk(src, {
    skip: new Set(["node_modules", "__tests__", "dist", "coverage"]),
  });
  if (files.length === 0) {
    console.error("✖ 未扫描到任何源文件，检查逻辑可能已失效");
    return 1;
  }

  const entries = files.map((file) => ({
    file: path.relative(root, file),
    source: fs.readFileSync(file, "utf8"),
  }));
  const violations = findOwnershipViolations(entries);

  if (violations.length > 0) {
    console.error(`✖ 发现 ${violations.length} 处关联表越权写入：`);
    for (const violation of violations) {
      console.error(
        `  ${violation.file}:${violation.line} ${violation.model}.${violation.method} 只能由 ${violation.owner} 写入`,
      );
    }
    return 1;
  }

  console.log(
    `✔ 关联表属主检查通过（${Object.keys(RELATION_OWNERS).length} 张表）`,
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  process.exit(run());
}

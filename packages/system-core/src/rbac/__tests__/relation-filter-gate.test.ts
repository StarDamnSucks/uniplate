/**
 * @file 嵌套关系软删除过滤门禁
 *
 * Prisma 软删除扩展只作用于顶层查询，对 `include`/`select` 的嵌套关系不生效。
 * 本门禁按「花括号块归属」扫描：每个 `select:`/`include:` 块内的
 * `role` / `dept` / `menu` 关系，必须在该关系自己的块里出现 `deletedAt`
 * 或复用的 `*_FILTER` 常量；`role: true` 简写直接报违规。
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

/** 仓库根目录（packages/system-core/src/rbac/__tests__ → 上溯 4 层） */
const REPO_ROOT = path.resolve(__dirname, "../../../../..");

/** 需要扫描的生产源码根目录（相对仓库根） */
const SOURCE_ROOTS = [
  "packages/server-core/src",
  "packages/system-core/src",
  "apps/admin-api/src",
];

/** 软删除模型对应的 Prisma 关系字段名 */
const SOFT_DELETE_RELATIONS = ["role", "dept", "menu"] as const;

/**
 * 显式豁免的嵌套查询。
 *
 * 键为 `<相对路径>:<关系字段>`，值必须写明为什么允许不带软删除过滤。
 * 只能用于「只取展示字段、不参与鉴权与写入」的场景。
 */
const ALLOWLIST: Record<string, string> = {
  "packages/system-core/src/user/user-read-model.ts:dept":
    "仅取 deptName 用于用户列表展示；用户已绑定的部门即使被软删也应保留名称，" +
    "写成过滤会让历史数据显示为空。该字段不参与鉴权或写入，且删除部门时" +
    "已禁止删除仍有用户绑定的部门。",
};

/** 递归收集 .ts 文件（跳过测试与构建产物） */
function collectSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (["__tests__", "node_modules", "dist"].includes(entry)) return [];
      return collectSourceFiles(full);
    }
    return full.endsWith(".ts") ? [full] : [];
  });
}

/** 从指定行开始截取一个花括号块（含首尾） */
function sliceBraceBlock(lines: string[], startLine: number): string {
  let depth = 0;
  let block = "";
  for (let index = startLine; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) break;
    block += `${line}\n`;
    for (const char of line) {
      if (char === "{") depth += 1;
      else if (char === "}") depth -= 1;
    }
    if (depth <= 0) break;
  }
  return block;
}

/** 一段文本是否带了软删除过滤 */
function hasSoftDeleteFilter(text: string): boolean {
  return /deletedAt/.test(text) || /_FILTER/.test(text);
}

/** 查询前缀里是否有针对该关系的过滤（如 `role: NOT_DELETED_ROLE_FILTER`） */
function hasRelationFilter(text: string, relation: string): boolean {
  const index = text.search(new RegExp(`\\b${relation}\\s*:`));
  if (index === -1) return false;
  const window = text.slice(index, index + 240);
  return /_FILTER/.test(window) || /deletedAt/.test(window);
}

/**
 * 扫描一段源码里的嵌套关系违规
 *
 * @param source - TS 源码
 * @returns 缺少软删除过滤的关系字段名（去重）
 */
export function findRelationViolations(source: string): string[] {
  const lines = source.split("\n");
  const violations = new Set<string>();

  lines.forEach((line, index) => {
    if (!/\b(select|include)\s*:\s*\{/.test(line)) return;
    const blockLines = sliceBraceBlock(lines, index).split("\n");
    const prefix = lines
      .slice(Math.max(0, index - 15), index)
      .join("\n");

    for (const relation of SOFT_DELETE_RELATIONS) {
      const objPattern = new RegExp(`\\b${relation}\\s*:\\s*\\{`);
      const shorthandPattern = new RegExp(`\\b${relation}\\s*:\\s*true\\b`);

      blockLines.forEach((blockLine, blockIndex) => {
        if (shorthandPattern.test(blockLine)) {
          if (!hasRelationFilter(prefix, relation)) violations.add(relation);
          return;
        }
        if (!objPattern.test(blockLine)) return;

        const relationBlock = sliceBraceBlock(blockLines, blockIndex);
        if (
          !hasSoftDeleteFilter(relationBlock) &&
          !hasRelationFilter(prefix, relation)
        ) {
          violations.add(relation);
        }
      });
    }
  });

  return [...violations];
}

/** 扫描出的违规项 */
interface Violation {
  /** 相对仓库根的路径 */
  file: string;
  /** 关系字段名 */
  relation: string;
  /** 是否已登记豁免 */
  allowlisted: boolean;
}

describe("嵌套关系软删除过滤", () => {
  const violations: Violation[] = [];

  for (const root of SOURCE_ROOTS) {
    for (const file of collectSourceFiles(path.join(REPO_ROOT, root))) {
      const relativePath = path.relative(REPO_ROOT, file);
      for (const relation of findRelationViolations(
        readFileSync(file, "utf8"),
      )) {
        violations.push({
          file: relativePath,
          relation,
          allowlisted: `${relativePath}:${relation}` in ALLOWLIST,
        });
      }
    }
  }

  it("应扫描到生产源码", () => {
    // 路径算错会让 violations 恒为空，门禁静默失效
    const count = collectSourceFiles(
      path.join(REPO_ROOT, "packages/system-core/src"),
    ).length;
    expect(count).toBeGreaterThan(10);
  });

  it("关系块自身带 deletedAt 或 *_FILTER 时放行", () => {
    expect(
      findRelationViolations(`
        prisma.sysUser.findMany({
          select: {
            userRoles: {
              where: { deletedAt: null },
              select: {
                role: { where: { deletedAt: null }, select: { roleName: true } },
              },
            },
          },
        });
      `),
    ).toEqual([]);
  });

  it("漏检 A：include 与 role 相隔多行也必须报", () => {
    expect(
      findRelationViolations(`
        prisma.sysUser.findMany({
          include: {
            sysUserRole: {
              where: { deletedAt: null },
              orderBy: { roleId: "asc" },
              role: { select: { roleName: true } },
            },
          },
        });
      `),
    ).toEqual(["role"]);
  });

  it("漏检 B：外层 where.deletedAt 不能覆盖内层裸 role", () => {
    expect(
      findRelationViolations(`
        prisma.sysUser.findMany({
          where: { deletedAt: null },
          select: {
            userRoles: { select: { role: { roleName: true } } },
          },
        });
      `),
    ).toEqual(["role"]);
  });

  it("role: true 简写必须报", () => {
    expect(
      findRelationViolations(`
        prisma.sysUser.findMany({
          include: { role: true },
        });
      `),
    ).toEqual(["role"]);
  });

  it("嵌套 role/dept/menu 查询必须带软删除过滤或显式豁免", () => {
    const missing = violations.filter((item) => !item.allowlisted);
    expect(
      missing,
      `以下嵌套查询缺少 deletedAt 过滤（软删除扩展不作用于 include/select）：\n` +
        missing
          .map(
            (item) =>
              `  ${item.file} → ${item.relation}: { ... }  ` +
              `（请在关系块内加 deletedAt: null 或复用 relation-filters 常量；` +
              `确为纯展示用途时登记到 ALLOWLIST 并写明理由）`,
          )
          .join("\n"),
    ).toEqual([]);
  });

  it("豁免清单不应残留失效条目", () => {
    const found = new Set(
      violations.map((item) => `${item.file}:${item.relation}`),
    );
    const stale = Object.keys(ALLOWLIST).filter((key) => !found.has(key));
    expect(
      stale,
      `以下豁免已不再命中任何嵌套查询，请删除：\n${stale.join("\n")}`,
    ).toEqual([]);
  });
});

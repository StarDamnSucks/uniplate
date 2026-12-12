#!/usr/bin/env node
/**
 * @file schema.prisma ↔ 数据库漂移检查
 *
 * 用 `prisma migrate diff` 比较「数据库当前态」与「schema.prisma 目标态」，
 * 任何非注释差异都失败。实测 `migrate diff` 会忽略 CHECK/部分唯一索引等
 * 原生对象，因此这里不做 allowlist；若未来出现原生对象差异，应精确登记
 * 而不是按子串忽略。需要 live DB；归入手动门禁组。
 */
import { execFileSync } from "node:child_process";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

/**
 * 去掉 SQL `--` 注释后是否仍有语句
 *
 * @param {string} sql
 * @returns {boolean}
 */
export function hasDrift(sql) {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n")
    .trim().length > 0;
}

function run() {
  const root = repoRoot();

  let output;
  try {
    output = execFileSync(
      "pnpm",
      [
        "-F",
        "@uniplate/database",
        "exec",
        "prisma",
        "migrate",
        "diff",
        "--from-schema-datasource",
        "prisma/schema.prisma",
        "--to-schema-datamodel",
        "prisma/schema.prisma",
        "--script",
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    console.error(
      "❌ schema drift 检查失败：请确认 PostgreSQL 可用且已执行 migrate。",
    );
    if (error.stderr) console.error(String(error.stderr).trim());
    return 1;
  }

  if (!hasDrift(output)) {
    console.log("✔ schema.prisma 与数据库一致（无漂移）");
    return 0;
  }

  console.error("❌ 发现 schema 漂移（数据库当前态 → schema.prisma）：");
  console.error(output.trim());
  console.error(
    "\n请补充迁移/回滚手工 DDL；若目标库包含其他项目表，请改用已 migrate 的测试库（如 uniplate_e2e）。",
  );
  return 1;
}

if (isMainModule(import.meta.url)) {
  process.exit(run());
}

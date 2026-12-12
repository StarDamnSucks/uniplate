#!/usr/bin/env node
/**
 * 校验 Prisma schema 无法表达的原生数据库对象。
 *
 * 期望清单在 `packages/database/contract/native-objects.json`，与
 * `check-schema-drift` 共用同一份真源。运行前需先执行 migrate deploy，
 * 并设置 DATABASE_URL。
 */
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

/** 原生对象清单（89 项） */
export const checks = JSON.parse(
  fs.readFileSync(
    fileURLToPath(new URL("../contract/native-objects.json", import.meta.url)),
    "utf8",
  ),
);

// 原生对象清单是数据文件，但每条 sql 会被 $queryRawUnsafe 执行；
// 只允许单条只读 SELECT/WITH，防止误把写操作放进 JSON。
for (const check of checks) {
  if (!/^\s*(SELECT|WITH)\b/i.test(check.sql) || check.sql.includes(";")) {
    throw new Error(`原生对象检查必须是单条只读 SQL：${check.name}`);
  }
}

/**
 * 执行全部检查项。
 *
 * @returns {Promise<number>} 失败数量（0 表示全部符合契约）
 */
export async function runChecks() {
  let failures = 0;
  for (const check of checks) {
    try {
      const rows = await prisma.$queryRawUnsafe(check.sql);
      if (rows.length > 0) console.log(`✅ ${check.name}`);
      else {
        console.error(`❌ ${check.name}`);
        failures += 1;
      }
    } catch (error) {
      console.error(
        `❌ ${check.name} (${error instanceof Error ? error.message : String(error)})`,
      );
      failures += 1;
    }
  }
  return failures;
}

/** 是否为命令行直接执行（被 import 时不跑检查，方便单测复用） */
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  let failed = 0;
  try {
    failed = await runChecks();
  } finally {
    await prisma.$disconnect();
  }

  if (failed > 0) {
    console.error(`\n${failed} 个原生对象缺失或定义不符`);
    process.exit(1);
  }

  console.log(`\n全部 ${checks.length} 个原生对象符合契约`);
}

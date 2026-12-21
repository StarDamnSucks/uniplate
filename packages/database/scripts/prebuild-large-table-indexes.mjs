#!/usr/bin/env node
/**
 * @file 在 `prisma migrate deploy` 之前并发预建大表索引
 *
 * 背景：Prisma 把每条迁移整体包进事务，迁移文件里不能写 `CREATE INDEX
 * CONCURRENTLY`。对 `LARGE_TABLES` 的索引若直接在迁移里创建，会在生产大表上
 * 长时间持有排他锁、阻塞写入。
 *
 * 本脚本读取 `lib/prebuild-indexes.mjs` 的登记表，只处理「尚未应用」且
 * 「目标表已存在」的迁移，在事务外执行 `CREATE INDEX CONCURRENTLY IF NOT
 * EXISTS`。随后 `prisma migrate deploy` 中的同名非并发语句因 `IF NOT EXISTS`
 * 变成 no-op。
 *
 * 注意：并发建索引失败会留下 INVALID 索引，同名 `IF NOT EXISTS` 会一直跳过它。
 * 因此这里发现 INVALID 会先并发删除再重建，建完还会再校验一次有效性。
 *
 * 用法：由 `scripts/migrate.mjs` 自动调用；也可单独执行
 *   DATABASE_URL=... node packages/database/scripts/prebuild-large-table-indexes.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PrismaClient } from "@prisma/client";

import {
  PREBUILD_INDEXES,
  extractDatabaseUrl,
  selectPrebuildIndexes,
} from "./lib/prebuild-indexes.mjs";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const MIGRATIONS_DIR = path.join(PACKAGE_ROOT, "prisma", "migrations");

/**
 * 解析数据库连接串：优先进程环境，其次 packages/database/.env（与 Prisma CLI 一致）。
 *
 * @returns {string}
 */
export function resolveDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = path.join(PACKAGE_ROOT, ".env");
  if (fs.existsSync(envPath)) {
    const fromFile = extractDatabaseUrl(fs.readFileSync(envPath, "utf8"));
    if (fromFile) return fromFile;
  }
  throw new Error(
    "未找到 DATABASE_URL：请设置环境变量，或在 packages/database/.env 中配置",
  );
}

/**
 * 列出磁盘上的迁移目录（只认含 migration.sql 的目录），按 Prisma 的顺序排序。
 *
 * @returns {string[]}
 */
export function listMigrationNames() {
  return fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(MIGRATIONS_DIR, entry.name, "migration.sql")),
    )
    .map((entry) => entry.name)
    .sort();
}

/**
 * 计算尚未应用的迁移。
 *
 * `_prisma_migrations` 不存在说明是全新库：所有迁移都算待应用（此时表也还不
 * 存在，预建选择会自然跳过）。
 *
 * @param {PrismaClient} prisma
 * @param {string[]} migrationNames
 * @returns {Promise<string[]>}
 */
export async function getPendingMigrations(prisma, migrationNames) {
  let rows;
  try {
    rows = await prisma.$queryRawUnsafe(
      "SELECT migration_name FROM _prisma_migrations " +
        "WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/42P01|_prisma_migrations.*(does not exist|不存在)/i.test(message)) {
      return migrationNames;
    }
    throw error;
  }

  const applied = new Set(rows.map((row) => row.migration_name));
  return migrationNames.filter((name) => !applied.has(name));
}

/**
 * 查询登记表中哪些表已经存在。
 *
 * @param {PrismaClient} prisma
 * @param {string[]} tables
 * @returns {Promise<string[]>}
 */
export async function getExistingTables(prisma, tables) {
  const existing = [];
  for (const table of [...new Set(tables)]) {
    const rows = await prisma.$queryRawUnsafe(
      "SELECT to_regclass($1) IS NOT NULL AS present",
      table,
    );
    if (rows[0]?.present) existing.push(table);
  }
  return existing;
}

/**
 * 读取索引当前状态。
 *
 * @param {PrismaClient} prisma
 * @param {string} index
 * @returns {Promise<{ valid: boolean, definition: string } | null>}
 */
async function getIndexState(prisma, index) {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS definition " +
      "FROM pg_index i WHERE i.indexrelid = to_regclass($1)",
    index,
  );
  return rows[0] ?? null;
}

/**
 * 确保索引依赖的扩展已安装。
 *
 * @param {PrismaClient} prisma
 * @param {string} extension
 */
async function ensureExtension(prisma, extension) {
  const rows = await prisma.$queryRawUnsafe(
    "SELECT 1 FROM pg_extension WHERE extname = $1",
    extension,
  );
  if (rows.length) return;
  console.log(`ℹ 安装索引依赖的扩展 ${extension}`);
  await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS "${extension}"`);
}

/**
 * 并发创建（或修复）一个索引。
 *
 * @param {PrismaClient} prisma
 * @param {import("./lib/prebuild-indexes.mjs").PrebuildIndex & { migration: string }} entry
 */
async function ensureConcurrentIndex(prisma, entry) {
  // 索引依赖的列可能由同一条待应用迁移新增：先幂等补列，否则并发建索引会
  // 因「列不存在」失败。迁移内保留同样的 IF NOT EXISTS 语句作为空库路径。
  for (const statement of entry.prepareSql ?? []) {
    console.log(`→ 准备索引 ${entry.index} 依赖的结构：${statement}`);
    await prisma.$executeRawUnsafe(statement);
  }

  if (entry.extension) await ensureExtension(prisma, entry.extension);

  const before = await getIndexState(prisma, entry.index);
  if (before && !before.valid) {
    console.warn(
      `⚠ 索引 ${entry.index} 处于 INVALID 状态（上次并发创建可能失败），先并发删除再重建`,
    );
    await prisma.$executeRawUnsafe(
      `DROP INDEX CONCURRENTLY IF EXISTS "${entry.index}"`,
    );
  } else if (before) {
    console.log(
      `✔ 索引 ${entry.index} 已存在且有效，跳过（迁移 ${entry.migration} 随后为 no-op）`,
    );
    return;
  }

  console.log(
    `→ 并发预建索引 ${entry.index}（表 ${entry.table}，迁移 ${entry.migration}）`,
  );
  await prisma.$executeRawUnsafe(entry.createSql);

  const after = await getIndexState(prisma, entry.index);
  if (!after?.valid) {
    throw new Error(
      `索引 ${entry.index} 创建后仍无效（INVALID）。` +
        `请检查并发建索引日志，删除该索引后重试：DROP INDEX CONCURRENTLY IF EXISTS "${entry.index}";`,
    );
  }
  console.log(`✔ 索引 ${entry.index} 已就绪`);
}

/**
 * 主流程。
 *
 * @returns {Promise<void>}
 */
export async function prebuildLargeTableIndexes() {
  const databaseUrl = resolveDatabaseUrl();
  process.env.DATABASE_URL = databaseUrl;
  const prisma = new PrismaClient();

  try {
    const migrationNames = listMigrationNames();
    const pending = await getPendingMigrations(prisma, migrationNames);
    const registered = Object.keys(PREBUILD_INDEXES);
    const pendingRegistered = pending.filter((name) => registered.includes(name));

    if (!pendingRegistered.length) {
      console.log("✔ 没有需要预建索引的待应用迁移");
      return;
    }

    const tables = pendingRegistered.flatMap((name) =>
      PREBUILD_INDEXES[name].map((entry) => entry.table),
    );
    const existingTables = await getExistingTables(prisma, tables);
    const selected = selectPrebuildIndexes({
      pendingMigrations: pendingRegistered,
      existingTables,
    });

    if (!selected.length) {
      console.log(
        "✔ 待应用迁移的目标表尚未创建（新库），迁移内建索引即可，无需预建",
      );
      return;
    }

    for (const entry of selected) {
      await ensureConcurrentIndex(prisma, entry);
    }
  } finally {
    await prisma.$disconnect();
  }
}

/** 是否为命令行直接执行（被 import 时不跑主流程，方便单测复用） */
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    await prebuildLargeTableIndexes();
  } catch (error) {
    console.error(`✖ 大表索引预建失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

#!/usr/bin/env node
/**
 * @file 索引使用审计 CLI
 *
 * 用 `pg_stat_user_indexes`（以及可选的 `pg_stat_statements`）核对索引是否
 * 被真实查询使用，为「空转/冗余索引」与「GIN trgm 写放大」的决策提供数据。
 *
 * 用法：
 *   DATABASE_URL=... pnpm audit:indexes
 *   DATABASE_URL=... pnpm audit:indexes -- --table sys_operation_log --trgm
 *   DATABASE_URL=... pnpm audit:indexes -- --json
 *
 * 生产库请连只读账号（见 scripts/setup-db-roles.sql）：本脚本只执行 SELECT。
 */
import { PrismaClient } from "@prisma/client";

import {
  parseAuditArgs,
  renderIndexReport,
} from "./lib/index-usage-report.mjs";

/**
 * 把已校验的表名拼成 SQL IN 列表
 *
 * @param {string[]} tables - parseAuditArgs 校验过的表名
 * @returns {string} 形如 `'sys_user', 'sys_role'`
 */
function toSqlTableList(tables) {
  return tables
    .map((table) => {
      // 防御性二次校验：即使调用方绕过 parseAuditArgs 也不能拼进任意 SQL
      if (!/^[a-z][a-z0-9_]*$/.test(table)) {
        throw new Error(`非法表名: ${table}`);
      }
      return `'${table}'`;
    })
    .join(", ");
}

/**
 * 采集索引级统计
 *
 * @param {PrismaClient} prisma - Prisma 客户端
 * @param {string[]} tables - 表名
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function loadIndexStats(prisma, tables) {
  return prisma.$queryRawUnsafe(`
    SELECT s.relname AS table_name,
           s.indexrelname AS index_name,
           s.idx_scan,
           s.idx_tup_read,
           s.idx_tup_fetch,
           pg_relation_size(s.indexrelid) AS size_bytes,
           pg_get_indexdef(s.indexrelid) AS index_def,
           s.last_idx_scan
    FROM pg_stat_user_indexes s
    WHERE s.relname IN (${toSqlTableList(tables)})
    ORDER BY s.relname, s.idx_scan ASC, pg_relation_size(s.indexrelid) DESC
  `);
}

/**
 * 采集表级访问统计，用于判断索引扫描占比是否合理
 *
 * @param {PrismaClient} prisma - Prisma 客户端
 * @param {string[]} tables - 表名
 * @returns {Promise<Array<Record<string, unknown>>>}
 */
async function loadTableStats(prisma, tables) {
  return prisma.$queryRawUnsafe(`
    SELECT relname,
           n_live_tup,
           seq_scan,
           idx_scan,
           n_tup_ins,
           n_tup_upd,
           n_tup_del
    FROM pg_stat_user_tables
    WHERE relname IN (${toSqlTableList(tables)})
    ORDER BY n_live_tup DESC
  `);
}

/**
 * 采集日志表相关的 pg_stat_statements 语句
 *
 * 扩展未安装或未 preload 时返回 null，让报告明确写出「不可用」而不是假装
 * 没有慢查询。
 *
 * @param {PrismaClient} prisma - Prisma 客户端
 * @param {number} limit - 最多返回条数
 * @returns {Promise<Array<Record<string, unknown>> | null>}
 */
async function loadStatements(prisma, limit) {
  const installed = await prisma.$queryRawUnsafe(
    "SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements'",
  );
  if (installed.length === 0) return null;

  try {
    return await prisma.$queryRawUnsafe(`
      SELECT calls,
             rows,
             round(total_exec_time::numeric, 1)::float8 AS total_ms,
             round(mean_exec_time::numeric, 2)::float8 AS mean_ms,
             left(regexp_replace(query, '[[:space:]]+', ' ', 'g'), 300) AS query
      FROM pg_stat_statements
      WHERE query ILIKE '%sys_operation_log%' OR query ILIKE '%sys_login_info%'
      ORDER BY total_exec_time DESC
      LIMIT ${Number(limit)}
    `);
  } catch {
    // 扩展装了但没 preload 时视图不可查询：按「不可用」处理
    return null;
  }
}

/**
 * JSON.stringify 的 BigInt 转换器
 *
 * Prisma 把 bigint 列映射为 JS BigInt，直接序列化会抛错；计数不会超过
 * Number 的安全范围，转成数字便于下游脚本消费。
 *
 * @param {string} _key - 字段名
 * @param {unknown} value - 字段值
 * @returns {unknown}
 */
function bigintReplacer(_key, value) {
  return typeof value === "bigint" ? Number(value) : value;
}

const prisma = new PrismaClient();

try {
  if (!process.env.DATABASE_URL) {
    throw new Error("缺少 DATABASE_URL（见 packages/database/.env.example）");
  }

  const options = parseAuditArgs(process.argv.slice(2));
  const allIndexes = await loadIndexStats(prisma, options.tables);
  const indexes = options.trgmOnly
    ? allIndexes.filter((row) => String(row.index_def).includes("gin_trgm_ops"))
    : allIndexes;
  const tables = await loadTableStats(prisma, options.tables);
  const statements = await loadStatements(prisma, options.statementLimit);
  const generatedAt = new Date();

  if (options.json) {
    const result = {
      generatedAt: generatedAt.toISOString(),
      tables: options.tables,
      trgmOnly: options.trgmOnly,
      indexes,
      tableStats: tables,
      statements,
    };
    process.stdout.write(`${JSON.stringify(result, bigintReplacer, 2)}\n`);
  } else {
    process.stdout.write(
      renderIndexReport({
        indexes,
        tables,
        statements,
        generatedAt,
        trgmOnly: options.trgmOnly,
      }),
    );
  }
} finally {
  await prisma.$disconnect();
}

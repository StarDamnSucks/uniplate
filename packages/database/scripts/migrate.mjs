#!/usr/bin/env node
/**
 * @file 数据库迁移唯一入口：先并发预建大表索引，再执行 `prisma migrate deploy`
 *
 * 直接运行 `prisma migrate deploy` 会绕过预建步骤，在大表上阻塞写入。
 * `packages/database` 的 `migrate` / `migrate:deploy` 与生产 compose 的
 * `migrate` 服务都指向本脚本，保证部署路径一致。
 *
 * 用法：
 *   pnpm -F @uniplate/database migrate
 *   node packages/database/scripts/migrate.mjs
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = fileURLToPath(new URL("../", import.meta.url));
const PREBUILD_SCRIPT = path.join(
  PACKAGE_ROOT,
  "scripts",
  "prebuild-large-table-indexes.mjs",
);
const PRISMA_CLI = path.join(
  PACKAGE_ROOT,
  "node_modules",
  "prisma",
  "build",
  "index.js",
);
const SCHEMA = path.join(PACKAGE_ROOT, "prisma", "schema.prisma");

/**
 * 用当前 Node 执行子进程并透传输出。
 *
 * @param {string[]} args
 * @returns {number}
 */
function runNode(args) {
  const result = spawnSync(process.execPath, args, {
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.signal) {
    throw new Error(`子进程被信号 ${result.signal} 终止`);
  }
  return result.status ?? 1;
}

try {
  const prebuildStatus = runNode([PREBUILD_SCRIPT]);
  if (prebuildStatus !== 0) {
    process.exit(prebuildStatus);
  }

  if (!fs.existsSync(PRISMA_CLI)) {
    throw new Error(`找不到 Prisma CLI：${PRISMA_CLI}`);
  }

  process.exit(runNode([PRISMA_CLI, "migrate", "deploy", "--schema", SCHEMA]));
} catch (error) {
  console.error(
    `✖ 数据库迁移失败：${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}

#!/usr/bin/env node
/**
 * 本地 E2E 前置：重置独立测试库并重新 seed。
 *
 * - 只允许重置名称包含 e2e/test 的数据库，避免误删开发库
 * - 设置 E2E_SKIP_RESET=1 可跳过
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  assertTestDatabaseUrl,
  assertTestRedisUrl,
  maskUrl,
  resolveE2eDatabaseUrl,
  resolveE2eRedisUrl,
} from "../tests/shared/e2e-target.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * 确保目标测试库存在。
 *
 * 并行分片会为每个 shard 生成 `_shardN` 库，但最初只有基础测试库。
 * 直接 DROP SCHEMA 会因数据库不存在报 P1003，因此先连到 postgres
 * 维护库检查并创建。
 */
async function ensureDatabase(databaseUrl, databaseName) {
  const requireFromDatabase = createRequire(
    join(ROOT, "packages/database/package.json"),
  );
  const { PrismaClient } = requireFromDatabase("@prisma/client");
  const maintenanceUrl = new URL(databaseUrl);
  maintenanceUrl.pathname = "/postgres";
  // 只改 pathname：清空 search 会丢掉 sslmode/pgbouncer 等连接参数，
  // 云 PG 或 PgBouncer 环境下会连不上，或静默降级为无 TLS。

  const prisma = new PrismaClient({
    datasources: { db: { url: maintenanceUrl.toString() } },
  });
  try {
    // 先断开所有残留连接：旧 API server 的 Prisma 连接会缓存 citext 类型 OID，
    // DROP SCHEMA 后继续使用会报 "cache lookup failed for type"。
    await prisma.$queryRawUnsafe(
      "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
      databaseName,
    );

    const rows = await prisma.$queryRawUnsafe(
      "SELECT 1 FROM pg_database WHERE datname = $1",
      databaseName,
    );
    if (rows.length === 0) {
      // 数据库名来自连接串，只允许常规标识符，避免 SQL 注入
      if (!/^[A-Za-z0-9_]+$/.test(databaseName)) {
        throw new Error(`非法数据库名: ${databaseName}`);
      }
      await prisma.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`);
      console.log(`🆕 已创建 E2E 数据库: ${databaseName}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}

if (process.env.E2E_SKIP_RESET === "1") {
  console.log("⏭️  跳过 E2E 数据库重置（E2E_SKIP_RESET=1）");
  process.exit(0);
}

const databaseUrl = resolveE2eDatabaseUrl();
const { databaseName } = assertTestDatabaseUrl(databaseUrl);
const testRedisUrl = assertTestRedisUrl(resolveE2eRedisUrl());

const env = {
  ...process.env,
  DATABASE_URL: databaseUrl,
  // seed 会清理菜单/权限/数据范围缓存。必须显式指向测试 Redis（默认 db1），
  // 否则会继承 shell 中的 REDIS_URL，可能清掉开发/生产实例的缓存。
  REDIS_URL: testRedisUrl,
  NODE_ENV: "test",
  SEED_ALLOW_DESTRUCTIVE: "true",
};

console.log(`🔄 重置 E2E 数据库: ${databaseName}`);

await ensureDatabase(databaseUrl, databaseName);

// db push 不会执行迁移中的 CREATE EXTENSION；先重建 public schema 并创建 pg_trgm、citext
execFileSync(
  "pnpm",
  [
    "-F",
    "@uniplate/database",
    "exec",
    "prisma",
    "db",
    "execute",
    "--stdin",
    "--schema",
    "prisma/schema.prisma",
  ],
  {
    env,
    input:
      "DROP SCHEMA IF EXISTS public CASCADE;\nCREATE SCHEMA public;\nCREATE EXTENSION IF NOT EXISTS pg_trgm;\nCREATE EXTENSION IF NOT EXISTS citext;\n",
    stdio: ["pipe", "inherit", "inherit"],
  },
);

// 并行分片时只生成一次 Prisma Client，避免多个 shard 同时写同一份生成物
if (process.env.E2E_SKIP_GENERATE !== "1") {
  execFileSync("pnpm", ["-F", "@uniplate/database", "generate"], {
    env,
    stdio: "inherit",
  });
}

// 使用迁移而非 db push，确保部分唯一索引与 CHECK 约束与生产一致
execFileSync(
  "pnpm",
  ["-F", "@uniplate/database", "exec", "prisma", "migrate", "deploy"],
  { env, stdio: "inherit" },
);

/** 清空测试 Redis 逻辑库，避免上一轮菜单/权限/配置缓存影响本轮。 */
async function flushTestRedis(redisUrl) {
  const requireFromDatabase = createRequire(
    join(ROOT, "packages/database/package.json"),
  );
  let Redis;
  try {
    Redis = requireFromDatabase("ioredis");
  } catch {
    console.warn("⚠️  未找到 ioredis，跳过 Redis 缓存清理");
    return;
  }
  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
  });
  try {
    await redis.connect();
    await redis.flushdb();
    console.log(`🧹 已清空测试 Redis: ${maskUrl(redisUrl)}`);
  } catch (error) {
    // FLUSHDB 失败不能继续跑测试：残留的权限/菜单/refresh 缓存会表现为
    // 偶发 401 或权限不生效，比「环境未清理」更难排查。
    if (process.env.E2E_ALLOW_REDIS_DIRTY === "1") {
      console.warn(
        `⚠️  Redis 清理失败但已设置 E2E_ALLOW_REDIS_DIRTY=1，继续执行: ${error.message}`,
      );
    } else {
      throw new Error(
        `Redis 清理失败（${error.message}）。` +
          "请检查测试 Redis 是否可写；确认可忽略时设置 E2E_ALLOW_REDIS_DIRTY=1。",
      );
    }
  } finally {
    redis.disconnect();
  }
}

console.log("🌱 重新导入 seed 数据");
execFileSync("pnpm", ["-F", "@uniplate/database", "seed"], {
  env,
  stdio: "inherit",
});

await flushTestRedis(testRedisUrl);

console.log("✅ E2E 数据库已重置");

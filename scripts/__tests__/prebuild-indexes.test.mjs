/**
 * @file 大表索引预建登记表与迁移入口的单测
 *
 * 目的：登记表是「部署前自动并发建索引」的唯一真源，一旦它与迁移 SQL、
 * LARGE_TABLES 或 package 脚本漂移，生产部署就会重新退回阻塞建索引。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  PREBUILD_INDEXES,
  extractDatabaseUrl,
  selectPrebuildIndexes,
} from "../../packages/database/scripts/lib/prebuild-indexes.mjs";
import { LARGE_TABLES } from "../check-migration-safety.mjs";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MIGRATIONS_DIR = path.join(
  REPO_ROOT,
  "packages/database/prisma/migrations",
);

test("selectPrebuildIndexes 只选待应用迁移且目标表已存在的索引", () => {
  const [migration, entries] = Object.entries(PREBUILD_INDEXES)[0];
  assert.ok(entries.length > 0);

  const selected = selectPrebuildIndexes({
    pendingMigrations: [migration],
    existingTables: entries.map((entry) => entry.table),
  });
  assert.deepEqual(
    selected.map((entry) => `${entry.migration}:${entry.index}`),
    entries.map((entry) => `${migration}:${entry.index}`),
  );
});

test("selectPrebuildIndexes 跳过已应用迁移或尚未建表的索引", () => {
  const [migration, entries] = Object.entries(PREBUILD_INDEXES)[0];
  assert.deepEqual(
    selectPrebuildIndexes({
      pendingMigrations: [],
      existingTables: entries.map((entry) => entry.table),
    }),
    [],
  );
  assert.deepEqual(
    selectPrebuildIndexes({
      pendingMigrations: [migration],
      existingTables: [],
    }),
    [],
  );
});

test("selectPrebuildIndexes 无参数时安全返回空数组", () => {
  assert.deepEqual(selectPrebuildIndexes(), []);
});

test("每个登记项都能在迁移 SQL 中找到同名索引与大表声明", () => {
  for (const [migration, entries] of Object.entries(PREBUILD_INDEXES)) {
    const migrationFile = path.join(MIGRATIONS_DIR, migration, "migration.sql");
    assert.ok(fs.existsSync(migrationFile), `迁移不存在：${migration}`);
    const sql = fs.readFileSync(migrationFile, "utf8");

    for (const entry of entries) {
      assert.match(
        entry.createSql,
        /^CREATE (UNIQUE )?INDEX CONCURRENTLY IF NOT EXISTS\b/,
        `${entry.index} 的预建 SQL 必须使用 CONCURRENTLY`,
      );
      assert.ok(
        sql.includes(entry.index),
        `${migration} 的迁移 SQL 中找不到索引 ${entry.index}`,
      );
      assert.ok(
        sql.includes(entry.table),
        `${migration} 的迁移 SQL 中找不到表 ${entry.table}`,
      );
      assert.ok(
        LARGE_TABLES.has(entry.table),
        `${entry.table} 不在 LARGE_TABLES 中，无需预建（或在门禁中漏登记）`,
      );
      for (const statement of entry.prepareSql ?? []) {
        assert.match(
          statement,
          /^ALTER TABLE .+ ADD COLUMN IF NOT EXISTS /i,
          `${entry.index} 的 prepareSql 必须是幂等的 ADD COLUMN IF NOT EXISTS`,
        );
        assert.ok(
          sql.includes(statement),
          `${migration} 的迁移 SQL 中找不到 prepareSql：${statement}`,
        );
      }
    }
  }
});

test("数据库包的 migrate 入口强制先执行预建脚本", () => {
  const pkg = JSON.parse(
    fs.readFileSync(
      path.join(REPO_ROOT, "packages/database/package.json"),
      "utf8",
    ),
  );

  for (const name of ["migrate", "migrate:deploy"]) {
    assert.match(
      pkg.scripts[name],
      /scripts\/migrate\.mjs/,
      `${name} 必须走统一迁移入口，不能直接调 prisma`,
    );
  }
  assert.match(
    pkg.scripts["migrate:prebuild"],
    /prebuild-large-table-indexes\.mjs/,
  );
});

test("生产 compose 与运行镜像都使用统一迁移入口", () => {
  const compose = fs.readFileSync(
    path.join(REPO_ROOT, "docker-compose.prod.yml"),
    "utf8",
  );
  const migrateService = compose.match(/\n {2}migrate:\n([\s\S]*?)\n {2}seed:\n/);
  assert.ok(migrateService, "生产 compose 缺少 migrate 服务");
  assert.match(
    migrateService[1],
    /command:\s*\["node",\s*"packages\/database\/scripts\/migrate\.mjs"\]/,
    "生产 migrate 服务不能绕过预建脚本直接调 prisma",
  );
  assert.match(
    migrateService[1],
    /target:\s*migrate\b/,
    "migrate 服务必须构建迁移专用 target，避免把 Prisma CLI 带进 API 运行镜像",
  );

  const dockerfile = fs.readFileSync(
    path.join(REPO_ROOT, "docker/Dockerfile.api"),
    "utf8",
  );
  assert.match(
    dockerfile,
    /COPY --from=builder \/migrate \/app\/packages\/database/,
    "迁移镜像必须包含 packages/database 的脚本与迁移文件",
  );
  assert.match(
    dockerfile,
    /CMD \["node", "packages\/database\/scripts\/migrate\.mjs"\]/,
    "迁移镜像默认命令必须走统一迁移入口",
  );
});

test("extractDatabaseUrl 支持常见 .env 写法并保留密码中的 #", () => {
  assert.equal(
    extractDatabaseUrl('DATABASE_URL="postgresql://u:p@h:5432/db"'),
    "postgresql://u:p@h:5432/db",
  );
  assert.equal(
    extractDatabaseUrl("export DATABASE_URL='postgresql://u:p@h/db'"),
    "postgresql://u:p@h/db",
  );
  assert.equal(
    extractDatabaseUrl("DATABASE_URL=postgresql://u:pa#ss@h/db"),
    "postgresql://u:pa#ss@h/db",
  );
  assert.equal(extractDatabaseUrl("REDIS_URL=redis://localhost"), null);
  assert.equal(extractDatabaseUrl("DATABASE_URL="), null);
});

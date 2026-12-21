/**
 * @file 大表索引预建登记表与选择逻辑
 *
 * Prisma 把每条迁移包在事务里执行，迁移文件内无法写 `CREATE INDEX
 * CONCURRENTLY`。对 `LARGE_TABLES`（见 scripts/check-migration-safety.mjs）
 * 的索引，必须先在事务外并发建好，迁移里的 `IF NOT EXISTS` 才会变成 no-op。
 *
 * 这里登记「迁移目录 → 需要在部署前并发预建的索引」。`migrate.mjs` 会在
 * `prisma migrate deploy` 之前读取本登记表：只处理尚未应用的迁移，且只在
 * 目标表已经存在时动手，因此新库（表还没建）与已升级库（迁移已应用）都不会
 * 产生多余操作。
 *
 * 新增此类迁移时，同步在这里登记；`scripts/__tests__/prebuild-indexes.test.mjs`
 * 会校验登记项与迁移 SQL、LARGE_TABLES 保持一致。
 */

/**
 * @typedef {{
 *   table: string,
 *   index: string,
 *   createSql: string,
 *   extension?: string,
 *   prepareSql?: string[],
 * }} PrebuildIndex
 */

/**
 * 按迁移目录登记的预建索引。
 *
 * `createSql` 必须是单条 `CREATE [UNIQUE] INDEX CONCURRENTLY IF NOT EXISTS`，
 * 与迁移里的非并发语句目标完全一致（索引名、表名、索引方法、列/表达式）。
 *
 * `prepareSql` 用于索引依赖的列由同一条待应用迁移新增的场景：并发建索引前
 * 必须先让列存在，否则预建会因「列不存在」直接失败。语句必须幂等
 * （`ADD COLUMN IF NOT EXISTS`），迁移里保留同样的语句作为空库路径。
 *
 * @type {Record<string, PrebuildIndex[]>}
 */
export const PREBUILD_INDEXES = {
  "20261221223000_add_login_log_user_id": [
    {
      table: "sys_login_info",
      index: "sys_login_info_user_time_id_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_user_time_id_idx" ' +
        'ON "sys_login_info" ("user_id", "login_time" DESC, "info_id" DESC)',
      prepareSql: [
        'ALTER TABLE "sys_login_info" ADD COLUMN IF NOT EXISTS "user_id" BIGINT',
      ],
    },
  ],
  "20261221061000_operation_log_delivery_idempotency": [
    {
      table: "sys_operation_log",
      index: "sys_operation_log_delivery_key_key",
      createSql:
        'CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_delivery_key_key" ' +
        'ON "sys_operation_log" ("delivery_key")',
      prepareSql: [
        'ALTER TABLE "sys_operation_log" ADD COLUMN IF NOT EXISTS "delivery_key" VARCHAR(64)',
      ],
    },
  ],
  "20261219090000_log_data_scope_indexes": [
    {
      table: "sys_operation_log",
      index: "sys_operation_log_dept_time_id_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_dept_time_id_idx" ' +
        'ON "sys_operation_log" ("dept_id", "operation_time" DESC, "operation_id" DESC)',
    },
    {
      table: "sys_operation_log",
      index: "sys_operation_log_user_time_id_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_user_time_id_idx" ' +
        'ON "sys_operation_log" ("user_id", "operation_time" DESC, "operation_id" DESC)',
    },
    {
      table: "sys_login_info",
      index: "sys_login_info_username_time_id_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_username_time_id_idx" ' +
        'ON "sys_login_info" ("username", "login_time" DESC, "info_id" DESC)',
    },
  ],
  "20261217003000_sys_user_dept_status_time_index": [
    {
      table: "sys_user",
      index: "sys_user_dept_status_time_active_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_user_dept_status_time_active_idx" ' +
        'ON "sys_user" ("dept_id", "status", "create_time" DESC, "user_id" DESC) ' +
        'WHERE "deleted_at" IS NULL',
    },
  ],
  "20261213100000_sys_user_email_trgm_index": [
    {
      table: "sys_user",
      index: "sys_user_email_trgm_idx",
      extension: "pg_trgm",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_user_email_trgm_idx" ' +
        'ON "sys_user" USING gin ("email" gin_trgm_ops)',
    },
  ],
  "20261215110000_log_archive_archived_at_index": [
    {
      table: "sys_operation_log_archive",
      index: "sys_operation_log_archive_archived_at_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_archive_archived_at_idx" ' +
        'ON "sys_operation_log_archive" ("archived_at")',
    },
    {
      table: "sys_login_info_archive",
      index: "sys_login_info_archive_archived_at_idx",
      createSql:
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_archive_archived_at_idx" ' +
        'ON "sys_login_info_archive" ("archived_at")',
    },
  ],
};

/**
 * 从待应用迁移中选出需要预建的索引。
 *
 * 表不存在时跳过：新库的迁移会先建表，空表上的普通 `CREATE INDEX` 是毫秒级；
 * 预建脚本在迁移之前运行，此时对它做并发建索引没有意义。
 *
 * @param {{ pendingMigrations?: string[], existingTables?: string[] }} input
 * @returns {Array<PrebuildIndex & { migration: string }>}
 */
export function selectPrebuildIndexes({
  pendingMigrations = [],
  existingTables = [],
} = {}) {
  const pending = new Set(pendingMigrations);
  const tables = new Set(existingTables);
  const selected = [];

  for (const [migration, entries] of Object.entries(PREBUILD_INDEXES)) {
    if (!pending.has(migration)) continue;
    for (const entry of entries) {
      if (tables.has(entry.table)) selected.push({ migration, ...entry });
    }
  }

  return selected;
}

/**
 * 从 `.env` 文本中取出 `DATABASE_URL`。
 *
 * 只做最小解析：支持 `export` 前缀、单/双引号；不处理变量展开，也不去掉
 * 未加引号值里的 `#`（密码可能包含它）。
 *
 * @param {string} content
 * @returns {string | null}
 */
export function extractDatabaseUrl(content) {
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?DATABASE_URL\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    let value = match[1];
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value || null;
  }
  return null;
}

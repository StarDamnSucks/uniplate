#!/usr/bin/env node
/**
 * @file 迁移重型 DDL 扫描
 *
 * Prisma 会把每条 `migration.sql` 整体包进事务，因此下列 DDL 无法使用
 * `CONCURRENTLY` / `NOT VALID`，在生产大表上会长时间持有排他锁：
 *
 *   1. alter-column-type           `ALTER COLUMN ... TYPE`：整表重写 + 重建索引
 *   2. create-index-nonconcurrent  非 `CONCURRENTLY` 的 `CREATE INDEX`
 *   3. add-constraint-not-valid    非 `NOT VALID` 的 `ADD CONSTRAINT`（全表校验）
 *   4. set-not-null                `ALTER COLUMN ... SET NOT NULL`（全表扫描）
 *   5. add-generated-stored-column `ADD COLUMN ... GENERATED ... STORED`（整表回填）
 *   6. add-column-not-null-no-default `ADD COLUMN ... NOT NULL` 且无 `DEFAULT`（非空表必失败）
 *   7. add-column-volatile-default `ADD COLUMN ... DEFAULT random()/gen_random_uuid()/nextval()`
 *      （易变默认值会让整表重写；PG11+ 只对常量默认值免重写）
 *   8. reindex-nonconcurrent      非 `CONCURRENTLY` 的 `REINDEX`（持锁重建）
 *   9. cluster-or-vacuum-full     `CLUSTER` / `VACUUM FULL`（整表重写并持有排他锁）
 *  10. lock-table                `LOCK TABLE`（显式排他锁）
 *  11. truncate-table            `TRUNCATE`（不可回滚的数据清空）
 *
 * 另有 3 条「破坏性」规则，不受 `LARGE_TABLES` 限制（数据/结构一旦删除无法
 * 回滚，与表大小无关），任何命中都必须在迁移里登记豁免：
 *
 *  12. drop-table                `DROP TABLE`
 *  13. drop-column               `ALTER TABLE ... DROP COLUMN`
 *  14. delete-from               `DELETE FROM`
 *
 * `DROP INDEX` / `DROP CONSTRAINT` / `DROP DEFAULT` 不在此列：索引与约束可以
 * 重建，不涉及数据丢失。
 *
 * 除破坏性规则外，只对 `LARGE_TABLES` 里的表判失败：配置级小表（sys_menu /
 * sys_config / sys_dept …）加索引、改列类型都只是毫秒级操作，一刀切会让正常
 * 迁移也过不去。同一条迁移里 `CREATE TABLE` 出来的新表自动视为安全（空表无
 * 数据可扫）。
 *
 * 历史已 applied 的迁移不能改文件（会破坏 Prisma checksum），只能在
 * `WAIVERS` 里逐个登记「允许的规则 + 为什么」；新增迁移命中即失败，必须按
 * 「大表索引」流程（先 CONCURRENTLY 预建、再提交迁移）改造后重试；破坏性
 * 迁移（DROP/DELETE）则必须先在 PR 里引用 preflight 结果与备份/恢复说明。
 *
 * 大表的实际行数/体积阈值见 `packages/database/prisma/preflight/preflight-data-integrity.sql` 第 4 节。
 */
import fs from "node:fs";
import path from "node:path";

import { isMainModule, repoRoot } from "./lib/repo.mjs";

const ROOT = repoRoot();
const MIGRATIONS_DIR = path.join(ROOT, "packages/database/prisma/migrations");

/** 是否由命令行直接执行（被单测 import 时不应有副作用，也不应 exit） */
const IS_MAIN = isMainModule(import.meta.url);

/**
 * 视为「大表」的集合：会随使用无限增长，或常见部署里就有十万行以上。
 *
 * 新增业务表且预期会长大的，必须加到这里，否则它的索引/约束不受门禁保护。
 *
 * 这里必须与 `packages/database/prisma/preflight/preflight-data-integrity.sql` 第 4 节的目标表保持
 * 一致：预检把 `sys_role` 也按 20 万行 / 1 GB 判定是否需要维护窗口，
 * 门禁若不算它，就会出现「预检要求停机、门禁却放行」的矛盾。
 */
export const LARGE_TABLES = new Set([
  "sys_operation_log",
  "sys_operation_log_archive",
  "sys_login_info",
  "sys_login_info_archive",
  "sys_user",
  "sys_role",
  // 关联表随用户/角色增长：在它们上面做重 DDL 同样需要维护窗口
  "sys_user_role",
  "sys_role_menu",
  "sys_role_dept",
]);

/**
 * 破坏性规则：删除数据或结构，命中即失败（除非对应迁移登记了豁免）。
 *
 * 与 `LARGE_TABLES` 无关：小表上的 `DROP TABLE` / `DROP COLUMN` / `DELETE FROM`
 * 同样是不可回滚的数据丢失。
 */
export const DESTRUCTIVE_RULES = new Set([
  "drop-table",
  "drop-column",
  "delete-from",
]);

/**
 * 历史迁移豁免清单
 *
 * 只允许登记「已经 applied、改文件会破坏 checksum」的迁移，并按规则精确豁免；
 * 未命中任何规则的条目会被提示删除，防止清单膨胀成通配符。
 */
export const WAIVERS = {
  "20261221223000_add_login_log_user_id": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "登录日志 user_id 复合索引按大表流程在事务外 CONCURRENTLY 预建（登记于 packages/database/scripts/lib/prebuild-indexes.mjs），迁移内 IF NOT EXISTS 为 no-op；静态门禁无法识别「已预建」状态。",
    appliedIn: ["dev"],
    addedAt: "2026-12-21",
  },
  "20261221061000_operation_log_delivery_idempotency": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "操作日志投递幂等键的唯一索引按大表流程在事务外 CONCURRENTLY 预建（登记于 packages/database/scripts/lib/prebuild-indexes.mjs），迁移内 IF NOT EXISTS 为 no-op；静态门禁无法识别「已预建」状态。",
    appliedIn: ["itest"],
    addedAt: "2026-12-21",
  },
  "20261219090000_log_data_scope_indexes": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "日志表的 dept/user/username 复合索引按大表流程在事务外 CONCURRENTLY 预建（登记于 packages/database/scripts/lib/prebuild-indexes.mjs），迁移内 IF NOT EXISTS 为 no-op；静态门禁无法识别「已预建」状态。",
    appliedIn: ["dev"],
    addedAt: "2026-12-18",
  },
  "20261217003000_sys_user_dept_status_time_index": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "sys_user 复合部分索引按大表流程在事务外 CONCURRENTLY 预建（登记于 packages/database/scripts/lib/prebuild-indexes.mjs），迁移内 IF NOT EXISTS 为 no-op；静态门禁无法识别「已预建」状态。",
    appliedIn: ["dev"],
    addedAt: "2026-12-16",
  },
  "20261215110000_log_archive_archived_at_index": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "归档表 archived_at 索引由 packages/database/scripts/migrate.mjs 在部署前事务外 CONCURRENTLY 预建，迁移内 IF NOT EXISTS 为 no-op；静态门禁无法识别「已预建」状态。",
    appliedIn: ["dev"],
    addedAt: "2026-12-15",
  },
  "20261213100000_sys_user_email_trgm_index": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "sys_user 邮箱 trigram 索引由 packages/database/scripts/migrate.mjs 在部署前事务外 CONCURRENTLY 预建，迁移内 IF NOT EXISTS 为 no-op；静态门禁无法识别「已预建」状态。",
    appliedIn: ["dev"],
    addedAt: "2026-12-13",
  },
  "20260711091152_fix_schema_relations": {
    rules: [
      "alter-column-type",
      "add-constraint-not-valid",
      "create-index-nonconcurrent",
      "set-not-null",
    ],
    reason:
      "建库期首轮关系修复，此时所有表均为空表（含 sys_role），改列类型、加约束与 SET NOT NULL 都不产生锁风险。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20260712095330_add_missing_indexes_and_defaults": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "建库期补索引与默认值；sys_role 当时代只有种子角色，非并发建索引是毫秒级。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20260711153034_second_round_optimizations": {
    rules: [
      "alter-column-type",
      "add-constraint-not-valid",
      "create-index-nonconcurrent",
      "drop-column",
    ],
    reason:
      "仍在建库/试运行初期（2026-07），日志表尚未接入真实流量，且 sys_user 只有种子账号。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261024130000_soft_delete_partial_unique_indexes": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "引入软删除部分唯一索引时 sys_user 仍是种子级体量；该索引现在是软删除正确性的基础，不可回退。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261030150000_normalize_columns_and_constraints": {
    rules: [
      "alter-column-type",
      "add-constraint-not-valid",
      "create-index-nonconcurrent",
      "drop-column",
    ],
    reason:
      "日志表 username 长度收敛为 VARCHAR(64)、枚举/范围约束与权限唯一索引；已记录在 runbook 持锁清单，后续同类约束必须走 NOT VALID。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261030160000_timestamps_and_log_indexes": {
    rules: ["alter-column-type", "set-not-null", "create-index-nonconcurrent"],
    reason:
      "timestamptz(3) 统一 + 日志索引，生产大表升级需维护窗口，已记录在 runbook 持锁清单（上一轮 P3-25）。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261031120000_optimize_log_indexes_and_pagination": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "分页稳定排序索引；迁移内注释已说明生产大表应先在事务外 CREATE INDEX CONCURRENTLY。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261031150000_data_integrity_citext_and_system_flags": {
    rules: ["alter-column-type"],
    reason:
      "sys_user.username 转 citext 会重写该表；已记录在 runbook 持锁清单。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261031160000_review_remediation_indexes": {
    rules: ["create-index-nonconcurrent"],
    reason: "补齐审计索引，已记录在 runbook 持锁清单。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261030180000_align_log_and_dept_fields": {
    rules: ["alter-column-type", "set-not-null"],
    reason:
      "日志表字段对齐与 SET NOT NULL，随 20261030160000 的维护窗口一并执行。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261108120000_user_role_trgm_indexes": {
    rules: ["create-index-nonconcurrent"],
    reason:
      "trgm 索引；sys_user/sys_role 体量远小于日志表，随维护窗口执行即可。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-11-13",
  },
  "20261112090000_citext_trgm_generated_column": {
    rules: ["create-index-nonconcurrent", "add-generated-stored-column"],
    reason:
      "生成列回填 sys_user/sys_role 并重建 trgm 索引；尚未在生产 applied，已登记 runbook 持锁清单，首次升级必须维护窗口。",
    appliedIn: ["dev", "itest"],
    addedAt: "2026-11-13",
  },

  // ── 破坏性语句（DROP TABLE / DROP COLUMN / DELETE FROM）历史豁免 ──
  // 这些迁移已 applied，改文件会破坏 Prisma checksum。新增迁移若含同类语句，
  // 必须在 PR 里引用 preflight 结果与备份/恢复说明，不能直接登记豁免。
  "20261110110000_clean_orphan_menus": {
    rules: ["delete-from"],
    reason:
      "历史迁移：DO 块内按父节点缺失清理孤儿菜单及其角色关联；已 applied。",
    appliedIn: ["dev", "itest"],
    addedAt: "2026-12-16",
  },
  "20261105210000_drop_config_notice_modules": {
    rules: ["drop-table", "delete-from"],
    reason:
      "历史迁移：移除 sys_config/sys_notice 模块（删表并清理菜单/角色关联）；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
  "20261025050000_remove_post_management": {
    rules: ["drop-table", "drop-column", "delete-from"],
    reason:
      "历史迁移：移除岗位管理模块（删 sys_post、sys_user.post_id 及菜单/角色关联）；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
  "20261025040000_remove_auth_operation_logs": {
    rules: ["delete-from"],
    reason: "历史迁移：清理认证类操作日志；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
  "20261025030000_fix_operation_log_operator": {
    rules: ["delete-from"],
    reason:
      "历史迁移：修正操作日志 operator 字段时删除无法归属的旧日志行；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
  "20261025015328_remove_user_sex": {
    rules: ["drop-column"],
    reason: "历史迁移：移除 sys_user.sex 列；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
  "20260703220000_add_deleted_at_column": {
    rules: ["drop-column", "delete-from"],
    reason:
      "历史迁移：软删除改造，删除各表旧 deleted 列并清理已标记删除的登录/操作日志；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
  "20260627152723_remove_user_roleid_use_user_role_table": {
    rules: ["drop-column"],
    reason:
      "历史迁移：删除 sys_user.role_id、改用 sys_user_role 关联表；已 applied。",
    appliedIn: ["dev", "itest", "prod"],
    addedAt: "2026-12-16",
  },
};

/** 豁免条目最长有效期（天）；超过后门禁输出警告，提醒复核 */
export const MAX_WAIVER_AGE_DAYS = 90;

/**
 * 校验 WAIVERS 元数据完整性并给出时效提示
 *
 * - 缺 `appliedIn` / `addedAt`：error（门禁失败）
 * - `addedAt` 超过 90 天：warning（不失败，提示复核）
 * - 未包含 `prod`：notice（首次升级需维护窗口）
 *
 * @param {Record<string, any>} waivers
 * @param {number} [now]
 * @returns {{ errors: string[], warnings: string[], notices: string[] }}
 */
export function validateWaiverMetadata(waivers, now = Date.now()) {
  const errors = [];
  const warnings = [];
  const notices = [];

  for (const [name, waiver] of Object.entries(waivers)) {
    if (!Array.isArray(waiver.appliedIn) || waiver.appliedIn.length === 0) {
      errors.push(`${name}: 缺少 appliedIn（如 ["dev","itest"]）`);
    }
    const addedAt = Date.parse(waiver.addedAt);
    if (!waiver.addedAt || Number.isNaN(addedAt)) {
      errors.push(`${name}: addedAt 缺失或不是合法日期`);
    } else {
      const days = Math.floor((now - addedAt) / 86_400_000);
      if (days < 0) {
        errors.push(`${name}: addedAt 不能是未来日期`);
      } else if (days > MAX_WAIVER_AGE_DAYS) {
        warnings.push(
          `${name}: 豁免已登记 ${days} 天（>${MAX_WAIVER_AGE_DAYS}），请复核是否仍需保留`,
        );
      }
    }
    if (Array.isArray(waiver.appliedIn) && !waiver.appliedIn.includes("prod")) {
      notices.push(`${name}: 尚未在生产 applied，首次升级需维护窗口`);
    }
  }

  return { errors, warnings, notices };
}

if (!fs.existsSync(MIGRATIONS_DIR) || !fs.statSync(MIGRATIONS_DIR).isDirectory()) {
  // 只在直接执行时报错；被单测 import 时不应因 cwd 不同而直接退出
  if (IS_MAIN) {
    console.error(`✖ 预期目录不存在：${path.relative(ROOT, MIGRATIONS_DIR)}`);
    process.exit(1);
  }
}

/**
 * 去掉注释、字符串字面量与 PL/pgSQL 函数体，保留标识符。
 *
 * 注释里的示例 SQL、`COMMENT ON` 的文案、`$$ ... $$` 函数体都不应被当成
 * 真实 DDL，否则会产生误报。
 */
function stripSql(sql) {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "-" && next === "-") {
      const nl = sql.indexOf("\n", i);
      i = nl === -1 ? sql.length : nl;
      out += " ";
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? sql.length : end + 2;
      out += " ";
      continue;
    }
    if (ch === "$") {
      const tag = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        i = end === -1 ? sql.length : end + tag[0].length;
        out += " $$ ";
        continue;
      }
    }
    if (ch === "'") {
      i += 1;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (sql[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      out += " '' ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 按顶层分号切分成语句（此时字符串与函数体已被替换，不用考虑嵌套） */
function splitStatements(sql) {
  return stripSql(sql)
    .split(";")
    .map((stmt) => stmt.trim())
    .filter(Boolean);
}

/**
 * 去掉 SQL `--` 与 `/* *\/` 注释，保留字符串字面量与换行
 *
 * JS 的 `stripComments` 只认 `//`，不能直接用于 PL/pgSQL。
 */
function stripSqlComments(sql) {
  let out = "";
  let i = 0;
  let quote = null;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      out += " ";
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        out += sql[i] === "\n" ? "\n" : " ";
        i += 1;
      }
      i += 2;
      out += " ";
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 提取 `$tag$ ... $tag$` 块（DO 块、函数体）
 *
 * 扫描时跳过 `--`/`/* *\/` 注释与单引号字符串，避免把注释/字符串里的
 * `DO $$` 误当成真实块；未闭合的块会带 `unclosed: true` 返回。
 *
 * @param {string} sql
 * @returns {Array<{ tag: string, content: string, start: number, end: number, unclosed?: boolean }>}
 */
export function extractDollarBlocks(sql) {
  const blocks = [];
  let i = 0;
  let quote = null;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (quote) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }

    if (ch === "'") {
      quote = "'";
      i += 1;
      continue;
    }

    if (ch === "-" && next === "-") {
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    if (ch === "$") {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const start = i;
        const bodyStart = i + tag[0].length;
        const close = sql.indexOf(tag[0], bodyStart);
        if (close === -1) {
          blocks.push({
            tag: tag[1] ?? "",
            content: sql.slice(bodyStart),
            start,
            end: sql.length,
            unclosed: true,
          });
          break;
        }
        blocks.push({
          tag: tag[1] ?? "",
          content: sql.slice(bodyStart, close),
          start,
          end: close + tag[0].length,
        });
        i = close + tag[0].length;
        continue;
      }
    }

    i += 1;
  }

  return blocks;
}

/**
 * 单个（可带引号的）标识符片段。
 *
 * 允许 `$`，因为 Prisma 生成的约束/索引名里会出现；不接受 `.`，
 * 以免把 `public.sys_user` 整体当成一个表名。整体带括号，调用处才能安全地
 * 追加 `*` / `?` / `.` 而不会被里面的 `|` 抢走优先级。
 */
export const IDENT = '(?:"[^"]+"|[\\w$]+)';

/**
 * `[schema.]table` 的捕获组。
 *
 * schema 前缀用贪婪的 `(?:IDENT.)*IDENT` 而不是「可选一段」：后者在
 * `"public"."sys_user"` 上会先满足于只匹配 `"public"`（正则是非锚定的，
 * 匹配到就停），导致表名被解析成 `public` 而漏报。
 */
const QUALIFIED = `((?:${IDENT}\\s*\\.\\s*)*${IDENT})`;

/**
 * 去掉 schema 前缀与标识符引号，只留表名，便于与 LARGE_TABLES 比较。
 *
 * 手写迁移常写成 `public.sys_user` 或 `"public"."sys_user"`；只取最后一段，
 * 否则表名会变成 `public`，直接从门禁里漏掉（这是本脚本曾经的误放行）。
 */
export function normalizeTable(name) {
  const parts = name.split(".").map((part) => part.trim());
  return parts[parts.length - 1].replace(/^"|"$/g, "").toLowerCase();
}

/**
 * 提取语句操作的目标表。
 *
 * 覆盖本文件关心的两种写法，并按 PostgreSQL 的完整语法顺序容忍修饰词：
 *
 *   ALTER TABLE [IF EXISTS] [ONLY] [schema.]tbl ...
 *   CREATE [UNIQUE] INDEX [CONCURRENTLY] [IF NOT EXISTS] name ON [ONLY] [schema.]tbl
 *
 * 一条语句可能同时改多个表（Prisma 不会这么生成，但手写会），因此返回数组。
 */
export function targetTables(statement) {
  const tables = new Set();
  for (const match of statement.matchAll(
    new RegExp(
      `\\bALTER\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?(?:ONLY\\s+)?${QUALIFIED}`,
      "gi",
    ),
  )) {
    tables.add(normalizeTable(match[1]));
  }
  for (const match of statement.matchAll(
    new RegExp(
      `\\bCREATE\\s+(?:UNIQUE\\s+)?INDEX\\b[\\s\\S]*?\\bON\\s+(?:ONLY\\s+)?${QUALIFIED}`,
      "gi",
    ),
  )) {
    tables.add(normalizeTable(match[1]));
  }
  // LOCK TABLE [ONLY] a [, b ...] [IN mode MODE] [NOWAIT]
  for (const match of statement.matchAll(
    /\bLOCK\s+TABLE\s+(?:ONLY\s+)?([\s\S]+?)(?:\s+IN\s+[\w\s]+?MODE|\s+NOWAIT|;|$)/gi,
  )) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+/)[0];
      if (name) tables.add(normalizeTable(name));
    }
  }
  // TRUNCATE [TABLE] [ONLY] a [, b ...] [RESTART IDENTITY | CASCADE | RESTRICT]
  for (const match of statement.matchAll(
    /\bTRUNCATE\s+(?:TABLE\s+)?(?:ONLY\s+)?([\s\S]+?)(?:\s+(?:RESTART|CONTINUE)\s+IDENTITY|\s+CASCADE|\s+RESTRICT|;|$)/gi,
  )) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+/)[0];
      if (name) tables.add(normalizeTable(name));
    }
  }
  // REINDEX [(...)] TABLE [CONCURRENTLY] [schema.]tbl
  for (const match of statement.matchAll(
    new RegExp(
      `\\bREINDEX\\b[\\s\\S]*?\\bTABLE\\s+(?:CONCURRENTLY\\s+)?${QUALIFIED}`,
      "gi",
    ),
  )) {
    tables.add(normalizeTable(match[1]));
  }
  // VACUUM [(...)] FULL [ANALYZE] [schema.]tbl
  for (const match of statement.matchAll(
    new RegExp(
      `\\bVACUUM\\s+(?:\\([^)]*\\)\\s*)?FULL\\s+(?:ANALYZE\\s+)?${QUALIFIED}`,
      "gi",
    ),
  )) {
    tables.add(normalizeTable(match[1]));
  }
  // CLUSTER [VERBOSE] [schema.]tbl [USING index]
  for (const match of statement.matchAll(
    new RegExp(`\\bCLUSTER\\s+(?:VERBOSE\\s+)?${QUALIFIED}`, "gi"),
  )) {
    tables.add(normalizeTable(match[1]));
  }
  // DROP TABLE [IF EXISTS] a [, b ...] [CASCADE | RESTRICT]
  for (const match of statement.matchAll(
    /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([\s\S]+?)(?:\s+CASCADE|\s+RESTRICT|;|$)/gi,
  )) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+/)[0];
      if (name) tables.add(normalizeTable(name));
    }
  }
  // DELETE FROM [ONLY] [schema.]tbl [WHERE ...]
  for (const match of statement.matchAll(
    new RegExp(`\\bDELETE\\s+FROM\\s+(?:ONLY\\s+)?${QUALIFIED}`, "gi"),
  )) {
    tables.add(normalizeTable(match[1]));
  }
  return [...tables];
}

/** 提取语句里 `CREATE TABLE` 建出的表（用于「同迁移新表豁免」） */
export function createdTables(statements) {
  const tables = new Set();
  for (const statement of statements) {
    for (const match of statement.matchAll(
      new RegExp(
        `\\bCREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?${QUALIFIED}`,
        "gi",
      ),
    )) {
      tables.add(normalizeTable(match[1]));
    }
  }
  return tables;
}

/**
 * 逐条语句匹配规则。
 *
 * `ADD CONSTRAINT` 可能在一个 `ALTER TABLE` 里写多条，需按片段分别判断
 * `NOT VALID`，否则一条带 `NOT VALID` 的语句会掩盖同语句里的另一条阻塞约束。
 */
function inspect(statement) {
  const hits = [];

  if (/\bALTER\s+COLUMN\b[\s\S]*?\bTYPE\b/i.test(statement)) {
    hits.push("alter-column-type");
  }

  if (
    /\bCREATE\s+(UNIQUE\s+)?INDEX\b/i.test(statement) &&
    !/\bCONCURRENTLY\b/i.test(statement)
  ) {
    hits.push("create-index-nonconcurrent");
  }

  // Prisma 把每条迁移包在事务里执行，`CREATE INDEX CONCURRENTLY` 在
  // `migrate deploy` 下必然报 "cannot run inside a transaction block"。
  // 早先把它当作 clean，等于放行一条部署必炸的迁移。
  if (
    /\bCREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(statement)
  ) {
    hits.push("create-index-concurrently-in-transaction");
  }

  if (/\bADD\s+CONSTRAINT\b/i.test(statement)) {
    for (const fragment of statement.split(/\bADD\s+CONSTRAINT\b/i).slice(1)) {
      if (!/\bNOT\s+VALID\b/i.test(fragment)) {
        hits.push("add-constraint-not-valid");
        break;
      }
    }
  }

  if (
    /\bALTER\s+COLUMN\b/i.test(statement) &&
    /\bSET\s+NOT\s+NULL\b/i.test(statement)
  ) {
    hits.push("set-not-null");
  }

  if (
    /\bADD\s+COLUMN\b/i.test(statement) &&
    /\bGENERATED\s+ALWAYS\s+AS\b/i.test(statement) &&
    /\bSTORED\b/i.test(statement)
  ) {
    hits.push("add-generated-stored-column");
  }

  // 无 DEFAULT 的 NOT NULL 新列在非空表上必然失败（PG 需要 DEFAULT 才能瞬间加列）
  if (/\bADD\s+COLUMN\b/i.test(statement)) {
    for (const fragment of statement.split(/\bADD\s+COLUMN\b/i).slice(1)) {
      const head = fragment.split(
        /,\s*(?=(?:ADD|ALTER|DROP|RENAME|SET)\b)/i,
      )[0];
      // 生成列的 NOT NULL 由表达式决定，已由 add-generated-stored-column 覆盖
      if (/\bGENERATED\b/i.test(head)) continue;
      if (/\bNOT\s+NULL\b/i.test(head) && !/\bDEFAULT\b/i.test(head)) {
        hits.push("add-column-not-null-no-default");
        break;
      }
    }
  }

  // 易变默认值：PG11+ 只对常量默认值免重写，random()/gen_random_uuid() 等仍整表重写
  if (
    /\bADD\s+COLUMN\b/i.test(statement) &&
    /\bDEFAULT\s+(?:\(?\s*)?(?:gen_random_uuid|uuid_generate_v\d|random|nextval|clock_timestamp)\s*\(/i.test(
      statement,
    )
  ) {
    hits.push("add-column-volatile-default");
  }

  if (/\bREINDEX\b/i.test(statement) && !/\bCONCURRENTLY\b/i.test(statement)) {
    hits.push("reindex-nonconcurrent");
  }

  if (/\bVACUUM\s+FULL\b/i.test(statement) || /\bCLUSTER\b/i.test(statement)) {
    hits.push("cluster-or-vacuum-full");
  }

  if (/\bLOCK\s+TABLE\b/i.test(statement)) {
    hits.push("lock-table");
  }

  if (/\bTRUNCATE\b/i.test(statement)) {
    hits.push("truncate-table");
  }

  // 破坏性规则：与表大小无关，分析阶段会跳过 LARGE_TABLES 过滤
  if (/\bDROP\s+TABLE\b/i.test(statement)) {
    hits.push("drop-table");
  }

  if (/\bDROP\s+COLUMN\b/i.test(statement)) {
    hits.push("drop-column");
  }

  if (/\bDELETE\s+FROM\b/i.test(statement)) {
    hits.push("delete-from");
  }

  return [...new Set(hits)];
}

/** 语句摘要，用于报错时定位 */
export function preview(statement) {
  const flat = statement.replace(/\s+/g, " ");
  return flat.length > 140 ? `${flat.slice(0, 140)}…` : flat;
}

/** 小表 DDL 只做汇总，避免刷屏把真正的违规挤出视野 */
export function summarizeSmallTableNotes(notes) {
  const byMigration = new Map();
  for (const note of notes) {
    byMigration.set(note.migration, (byMigration.get(note.migration) ?? 0) + 1);
  }
  return [...byMigration.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([migration, count]) => `  - ${migration}（${count} 处）`)
    .join("\n");
}

/**
 * 扫描单个迁移的内容（纯函数，供单测直接调用）。
 *
 * 返回该迁移里的违规列表、被判为小表而跳过门禁的明细，以及实际命中的
 * 豁免规则集合（用于检测白名单条目是否已经过期）。
 */
/** 读取紧邻 DO 块之前的 allow-ddl-in-do 注释（必须带原因） */
function doWaiverReason(sql, block) {
  const beforeBlock = sql
    .slice(0, block.start)
    .replace(/\bDO\s*$/i, "");
  const lines = beforeBlock.split("\n");
  const lastLine =
    [...lines].reverse().find((line) => line.trim().length > 0) ?? "";
  const match =
    /^\s*--\s*migration-safety:\s*allow-ddl-in-do\s+(\S.+)$/.exec(lastLine);
  return match ? match[1].trim() : null;
}

export function analyzeMigration(sql, waiver) {
  const statements = splitStatements(sql);
  const dollarBlocks = extractDollarBlocks(sql);
  const unclosed = dollarBlocks.filter((block) => block.unclosed);
  if (unclosed.length > 0) {
    return {
      violations: [
        {
          rule: "unclosed-dollar-block",
          tables: "(未知)",
          statement: "未闭合的 $tag$ 块",
        },
      ],
      smallTableCandidates: [],
      usedRules: new Set(),
      doWaivers: [],
    };
  }

  const blockEntries = dollarBlocks.map((block) => ({
    content: stripSqlComments(block.content),
    reason: doWaiverReason(sql, block),
  }));
  const blockContents = blockEntries.map((entry) => entry.content);
  const blockSet = new Set(blockContents);
  const allowedBlockContents = new Set(
    blockEntries.filter((entry) => entry.reason).map((entry) => entry.content),
  );
  // DO/函数体单独扫描一次；显式注释豁免时只跳过对应块
  const scanStatements = [
    ...statements,
    ...blockContents.filter((content) => !allowedBlockContents.has(content)),
  ];
  // 同一条迁移里新建的表，本迁移内对它做任何 DDL 都是空表操作
  const newTables = createdTables([...statements, ...blockContents]);
  const doWaivers = blockEntries
    .filter((entry) => entry.reason)
    .map((entry) => entry.reason);

  const violations = [];
  const smallTableCandidates = [];
  const usedRules = new Set();

  for (const statement of scanStatements) {
    const rules = inspect(statement);
    if (!rules.length) continue;

    const tables = targetTables(statement);
    const relevant = tables.filter(
      (table) => LARGE_TABLES.has(table) && !newTables.has(table),
    );

    /**
     * 记一条违规；命中该迁移的豁免时只登记「已用规则」。
     *
     * @param {string} rule
     * @param {string} tableLabel
     */
    const record = (rule, tableLabel) => {
      if (waiver?.rules.includes(rule)) {
        usedRules.add(rule);
        return;
      }
      violations.push({
        rule,
        tables: tableLabel,
        statement: preview(statement),
      });
    };

    // 破坏性规则不看表大小：小表上的 DROP/DELETE 同样是不可回滚的数据丢失。
    // 解析不出目标表（DO 块里的 format()/EXECUTE 拼接）时 fail-closed。
    for (const rule of rules.filter((item) => DESTRUCTIVE_RULES.has(item))) {
      record(rule, tables.length ? tables.join(", ") : "(未知目标表)");
    }

    const sizedRules = rules.filter((rule) => !DESTRUCTIVE_RULES.has(rule));
    if (!sizedRules.length) continue;

    if (!relevant.length) {
      if (blockSet.has(statement) && tables.length === 0) {
        // DO 块里用 format()/EXECUTE 拼接表名时无法解析目标，fail-closed
        for (const rule of sizedRules) {
          violations.push({
            rule,
            tables: "(未知目标表)",
            statement: preview(statement),
          });
        }
        continue;
      }
      smallTableCandidates.push({
        tables: tables.length ? tables.join(", ") : "(未知目标表)",
        rules: sizedRules,
        statement: preview(statement),
      });
      continue;
    }

    for (const rule of sizedRules) {
      record(rule, relevant.join(", "));
    }
  }

  return { violations, smallTableCandidates, usedRules, doWaivers };
}

/** 扫描全部迁移目录；`--verbose` 只影响输出，不影响判定 */
export function scanMigrations(migrationDirs) {
  const violations = [];
  const smallTableNotes = [];
  const usedWaivers = new Set();
  const doWaivers = [];

  for (const dir of migrationDirs) {
    const file = path.join(MIGRATIONS_DIR, dir, "migration.sql");
    if (!fs.existsSync(file)) continue;

    const {
      violations: dirViolations,
      smallTableCandidates,
      usedRules,
      doWaivers: dirDoWaivers,
    } = analyzeMigration(fs.readFileSync(file, "utf8"), WAIVERS[dir]);

    for (const item of dirViolations) {
      violations.push({ migration: dir, ...item });
    }
    for (const item of smallTableCandidates) {
      smallTableNotes.push({ migration: dir, ...item });
    }
    for (const reason of dirDoWaivers) {
      doWaivers.push({ migration: dir, reason });
    }
    if (usedRules.size) usedWaivers.add(dir);
  }

  return { violations, smallTableNotes, usedWaivers, doWaivers };
}

/**
 * 迁移目录为空时失败，避免「扫描面为空也算通过」。
 *
 * @param {string[]} migrationDirs
 */
export function assertMigrationDirsNotEmpty(migrationDirs) {
  if (migrationDirs.length === 0) {
    throw new Error("未发现任何迁移目录，检查逻辑可能已失效");
  }
}

function main() {
  const migrationDirs = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  assertMigrationDirsNotEmpty(migrationDirs);

  const { violations, smallTableNotes, usedWaivers, doWaivers } =
    scanMigrations(migrationDirs);

  const errors = [];

  const waiverMeta = validateWaiverMetadata(WAIVERS);
  errors.push(...waiverMeta.errors);
  for (const warning of waiverMeta.warnings) {
    console.warn(`⚠ ${warning}`);
  }
  for (const notice of waiverMeta.notices) {
    console.log(`ℹ ${notice}`);
  }
  for (const item of doWaivers) {
    console.log(
      `ℹ ${item.migration} 使用 allow-ddl-in-do：${item.reason}`,
    );
  }

  const unknownWaivers = Object.keys(WAIVERS).filter(
    (name) => !migrationDirs.includes(name),
  );
  if (unknownWaivers.length) {
    errors.push(
      `✖ 白名单引用了不存在的迁移目录（拼写错误或目录已重命名）：\n${unknownWaivers
        .map((name) => `  - ${name}`)
        .join("\n")}`,
    );
  }

  const staleWaivers = Object.keys(WAIVERS).filter(
    (name) => !usedWaivers.has(name),
  );
  if (staleWaivers.length) {
    errors.push(
      `✖ 以下白名单条目已不再命中任何规则，请从 WAIVERS 中删除：\n${staleWaivers
        .map((name) => `  - ${name}`)
        .join("\n")}`,
    );
  }

  if (violations.length) {
    const grouped = new Map();
    for (const item of violations) {
      const list = grouped.get(item.migration) ?? [];
      list.push(item);
      grouped.set(item.migration, list);
    }
    const detail = [...grouped.entries()]
      .map(
        ([migration, items]) =>
          `  ${migration}\n${items
            .map(
              (item) => `    - [${item.rule}] (${item.tables}) ${item.statement}`,
            )
            .join("\n")}`,
      )
      .join("\n");
    errors.push(
      `✖ 发现 ${violations.length} 处未登记的大表重型 DDL：\n${detail}\n\n` +
        "处理方式（任选其一）：\n" +
        "  1) 大表索引先拆后建：先在事务外手工\n" +
        "     CREATE INDEX CONCURRENTLY 预建索引，再提交 IF NOT EXISTS 迁移；\n" +
        "     约束改 NOT VALID + 单独 VALIDATE CONSTRAINT。\n" +
        "  2) 若确实无法拆分（如 ALTER COLUMN TYPE 必须整表重写），先登记持锁清单，\n" +
        "     再在本脚本 WAIVERS 中按规则精确豁免并写明原因。",
    );
  }

  if (errors.length) {
    console.error(errors.join("\n\n"));
    if (smallTableNotes.length) {
      console.error(
        `\nℹ 另有 ${smallTableNotes.length} 处小表 DDL 未计入门禁（仅提示）：\n` +
          summarizeSmallTableNotes(smallTableNotes),
      );
    }
    process.exit(1);
  }

  if (smallTableNotes.length) {
    console.log(
      `ℹ ${smallTableNotes.length} 处小表 DDL 跳过门禁（表不在 LARGE_TABLES 内；` +
        `需要明细时加 --verbose）`,
    );
    if (process.argv.includes("--verbose")) {
      console.log(summarizeSmallTableNotes(smallTableNotes));
    }
  }
  console.log(
    `✔ 迁移重型 DDL 扫描通过（${migrationDirs.length} 个迁移，${Object.keys(WAIVERS).length} 条历史豁免）`,
  );
}

// 仅在直接执行时跑主流程；被单测 import 时不产生副作用
if (IS_MAIN) {
  try {
    main();
  } catch (error) {
    console.error(`✖ ${error.message}`);
    process.exit(1);
  }
}

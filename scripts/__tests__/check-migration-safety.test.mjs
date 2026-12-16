/**
 * @file 迁移重型 DDL 门禁的单测
 *
 * 目的是把「门禁本身的失效」也纳入回归：脚本曾经把
 * `ALTER TABLE public.sys_user` / `CREATE INDEX ... ON public.sys_user`
 * 解析成表名 `public`，从而对大表违规静默放行——这种 bug 不会让任何
 * 业务测试变红，只能靠本文件兜住。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  LARGE_TABLES,
  WAIVERS,
  analyzeMigration,
  extractDollarBlocks,
  assertMigrationDirsNotEmpty,
  normalizeTable,
  targetTables,
  validateWaiverMetadata,
} from "../check-migration-safety.mjs";

/** 断言当前 SQL 会被判为违规，并返回命中的规则名 */
function expectViolation(sql, expectedRule) {
  const { violations } = analyzeMigration(sql);
  assert.ok(
    violations.length > 0,
    `应判违规但被放行：${sql.replace(/\s+/g, " ")}`,
  );
  assert.ok(
    violations.some((item) => item.rule === expectedRule),
    `期望命中 ${expectedRule}，实际为 ${violations.map((v) => v.rule).join(",")}`,
  );
}

/** 断言当前 SQL 不产生任何违规 */
function expectClean(sql, message) {
  const { violations } = analyzeMigration(sql);
  assert.equal(
    violations.length,
    0,
    message ?? `不应判违规：${sql.replace(/\s+/g, " ")}`,
  );
}

test("表名解析：去掉 schema 前缀与引号", () => {
  assert.equal(normalizeTable("sys_user"), "sys_user");
  assert.equal(normalizeTable('"sys_user"'), "sys_user");
  assert.equal(normalizeTable("public.sys_user"), "sys_user");
  assert.equal(normalizeTable('"public"."sys_user"'), "sys_user");
  assert.equal(normalizeTable(" other . sys_user "), "sys_user");
});

test("表名解析：ALTER TABLE 的各种修饰词顺序", () => {
  assert.deepEqual(targetTables("ALTER TABLE sys_user ADD COLUMN a int"), ["sys_user"]);
  assert.deepEqual(targetTables("ALTER TABLE ONLY sys_user SET NOT NULL"), ["sys_user"]);
  assert.deepEqual(targetTables("ALTER TABLE IF EXISTS sys_user ADD COLUMN a int"), [
    "sys_user",
  ]);
  assert.deepEqual(targetTables("ALTER TABLE IF EXISTS ONLY public.sys_user DROP COLUMN a"), [
    "sys_user",
  ]);
});

test("表名解析：CREATE INDEX 的 ON [ONLY] [schema.]table", () => {
  assert.deepEqual(targetTables("CREATE INDEX i ON sys_user (id)"), ["sys_user"]);
  assert.deepEqual(targetTables("CREATE INDEX i ON ONLY public.sys_user (id)"), [
    "sys_user",
  ]);
  assert.deepEqual(targetTables('CREATE UNIQUE INDEX "i" ON ONLY "public"."sys_user" (id)'), [
    "sys_user",
  ]);
});

test("回归：schema 限定的 ALTER COLUMN TYPE 必须拦住", () => {
  expectViolation(
    "ALTER TABLE public.sys_operation_log ALTER COLUMN msg TYPE varchar(4096)",
    "alter-column-type",
  );
  expectViolation(
    'ALTER TABLE "public"."sys_user" ALTER COLUMN username TYPE varchar(200)',
    "alter-column-type",
  );
});

test("回归：schema 限定的非并发 CREATE INDEX 必须拦住", () => {
  expectViolation(
    "CREATE INDEX bypass_idx ON public.sys_login_info (username)",
    "create-index-nonconcurrent",
  );
  expectViolation(
    'CREATE INDEX bypass_idx2 ON ONLY "public"."sys_user" (nickname)',
    "create-index-nonconcurrent",
  );
});

test("回归：ONLY / IF EXISTS 不能绕过 SET NOT NULL 与约束校验", () => {
  expectViolation("ALTER TABLE ONLY sys_user ALTER COLUMN a SET NOT NULL", "set-not-null");
  expectViolation(
    "ALTER TABLE IF EXISTS sys_user ADD CONSTRAINT c CHECK (a > 0)",
    "add-constraint-not-valid",
  );
});

test("生成列回填 sys_user 判违规", () => {
  expectViolation(
    "ALTER TABLE sys_user ADD COLUMN search TEXT GENERATED ALWAYS AS (lower(username)) STORED",
    "add-generated-stored-column",
  );
});

test("CONCURRENTLY 与 NOT VALID 语义应与迁移执行方式一致", () => {
  // Prisma 把每条迁移包在事务里：CONCURRENTLY 在 migrate deploy 下必报
  // 「cannot run inside a transaction block」，必须视为违规并提示手工建索引
  const { violations } = analyzeMigration(
    "CREATE INDEX CONCURRENTLY i ON public.sys_user (nickname)",
  );
  assert.deepEqual(
    violations.map((item) => item.rule),
    ["create-index-concurrently-in-transaction"],
  );
  expectClean("ALTER TABLE sys_user ADD CONSTRAINT c CHECK (a > 0) NOT VALID");
});

test("同一语句内混写 NOT VALID 与阻塞约束时仍报违规", () => {
  expectViolation(
    "ALTER TABLE sys_user ADD CONSTRAINT a CHECK (x > 0) NOT VALID, ADD CONSTRAINT b CHECK (y > 0)",
    "add-constraint-not-valid",
  );
});

test("同一条迁移里新建的大表名不判违规（空表无数据可扫）", () => {
  const sql = [
    "CREATE TABLE public.sys_user (id BIGINT PRIMARY KEY)",
    "ALTER TABLE public.sys_user ALTER COLUMN id TYPE NUMERIC(20)",
    "CREATE INDEX i ON public.sys_user (id)",
  ].join(";\n");
  expectClean(sql, "本迁移内新建的表不应被当成历史大表");
});

test("小表 DDL 只进提示，不算违规", () => {
  const { violations, smallTableCandidates } = analyzeMigration(
    "CREATE INDEX i ON sys_menu (path)",
  );
  assert.equal(violations.length, 0);
  assert.equal(smallTableCandidates.length, 1);
  assert.equal(smallTableCandidates[0].tables, "sys_menu");
});

test("注释与字符串里的示例 SQL 不产生误报", () => {
  const sql = [
    "-- 示例：ALTER TABLE sys_user ALTER COLUMN username TYPE varchar(200);",
    "/* CREATE INDEX i ON sys_operation_log (username); */",
    "COMMENT ON TABLE sys_menu IS 'ALTER TABLE sys_user ALTER COLUMN a TYPE text';",
  ].join("\n");
  expectClean(sql);
});

test("PL/pgSQL 函数体里的 DDL 也要扫描", () => {
  const sql = `DO $$
BEGIN
  EXECUTE 'ALTER TABLE sys_user ALTER COLUMN username TYPE varchar(200)';
END
$$;`;
  const { violations } = analyzeMigration(sql);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "alter-column-type");
});

test("白名单按规则精确豁免，未登记的规则仍然违规", () => {
  const sql =
    "ALTER TABLE sys_user ALTER COLUMN a TYPE text; ALTER TABLE sys_user ALTER COLUMN b SET NOT NULL";
  const { violations, usedRules } = analyzeMigration(sql, {
    rules: ["alter-column-type"],
    reason: "测试用：只豁免改列类型",
  });
  assert.deepEqual([...usedRules], ["alter-column-type"]);
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "set-not-null");
});

test("大表清单必须覆盖 preflight 第 4 节的全部目标表", () => {
  // preflight-data-integrity.sql 第 4 节按「20 万行 / 1 GB」判定 sys_role 是否
  // 需要维护窗口；门禁若不认 sys_role，就会出现「预检要求停机、门禁放行」。
  const preflightTargets = [
    "sys_operation_log",
    "sys_operation_log_archive",
    "sys_login_info",
    "sys_login_info_archive",
    "sys_user",
    "sys_role",
  ];
  for (const table of preflightTargets) {
    assert.ok(LARGE_TABLES.has(table), `${table} 应在大表清单内`);
  }
  // 反向：清单里的每张表都应真的出现在 preflight 脚本中，避免两边漂移
  const preflightPath = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../packages/database/prisma/preflight/preflight-data-integrity.sql",
  );
  const sql = fs.readFileSync(preflightPath, "utf8");
  for (const table of LARGE_TABLES) {
    assert.ok(
      sql.includes(`'${table}'`),
      `${table} 在大表清单里，但 preflight-data-integrity.sql 第 4 节查不到`,
    );
  }
});

test("真实迁移目录：现有全部迁移通过门禁（不依赖 process.cwd）", () => {
  const migrationsDir = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../packages/database/prisma/migrations",
  );
  const dirs = fs
    .readdirSync(migrationsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.ok(dirs.length >= 40, `预期至少 40 条迁移，实际 ${dirs.length}`);

  // 与 CLI 同口径：白名单存在但目录缺失、或条目不再命中，都应视为失败
  for (const name of Object.keys(WAIVERS)) {
    assert.ok(dirs.includes(name), `白名单引用了不存在的迁移目录：${name}`);
  }

  const failing = [];
  for (const dir of dirs) {
    const file = path.join(migrationsDir, dir, "migration.sql");
    if (!fs.existsSync(file)) continue;
    const { violations, usedRules } = analyzeMigration(
      fs.readFileSync(file, "utf8"),
      WAIVERS[dir],
    );
    if (violations.length) {
      failing.push(`${dir}: ${violations.map((v) => v.rule).join(",")}`);
    }
    const waiver = WAIVERS[dir];
    if (waiver && usedRules.size === 0) {
      failing.push(`${dir}: 白名单条目未命中任何规则，应删除`);
    }
  }
  assert.deepEqual(failing, [], `存在未登记的违规迁移：\n${failing.join("\n")}`);
});

test("迁移目录为空必须失败", () => {
  assert.throws(
    () => assertMigrationDirsNotEmpty([]),
    /未发现任何迁移目录/,
  );
  assert.doesNotThrow(() => assertMigrationDirsNotEmpty(["20260101000000_a"]));
});

test("DO 块内大表 CREATE INDEX 必须违规", () => {
  const { violations } = analyzeMigration(
    "DO $$ BEGIN CREATE INDEX i ON sys_operation_log (username); END $$;",
  );
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "create-index-nonconcurrent");
});

test("DO 块内大表 ALTER COLUMN TYPE 必须违规", () => {
  const { violations } = analyzeMigration(
    "DO $$ BEGIN ALTER TABLE sys_operation_log ALTER COLUMN msg TYPE varchar(4096); END $$;",
  );
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "alter-column-type");
});

test("DO 块内 EXECUTE 动态 CREATE INDEX 必须违规", () => {
  const { violations } = analyzeMigration(
    "DO $$ BEGIN EXECUTE 'CREATE INDEX i ON sys_operation_log (username)'; END $$;",
  );
  assert.equal(violations.length, 1);
  assert.equal(violations[0].rule, "create-index-nonconcurrent");
});

test("allow-ddl-in-do 注释放行 DO 块 DDL", () => {
  const { violations } = analyzeMigration(
    "-- migration-safety: allow-ddl-in-do 临时运维脚本\nDO $$ BEGIN CREATE INDEX i ON sys_operation_log (username); END $$;",
  );
  assert.equal(violations.length, 0);
});

test("WAIVERS 元数据完整", () => {
  // 用当前时间校验：新增的豁免条目必然晚于写死的旧日期，写死会让门禁永远失败
  const { errors } = validateWaiverMetadata(WAIVERS, Date.now());
  assert.deepEqual(errors, []);
});

test("WAIVERS 缺 appliedIn/addedAt 报错", () => {
  const { errors } = validateWaiverMetadata(
    { x: { rules: [], reason: "test" } },
    Date.parse("2026-11-13"),
  );
  assert.equal(errors.length, 2);
});

test("WAIVERS 超过 90 天给警告，未 applied 给提示", () => {
  const { warnings, notices } = validateWaiverMetadata(
    {
      x: {
        rules: [],
        reason: "test",
        appliedIn: ["dev", "itest"],
        addedAt: "2026-01-01",
      },
    },
    Date.parse("2026-11-13"),
  );
  assert.equal(warnings.length, 1);
  assert.equal(notices.length, 1);
});

test("DO 块里的 SQL -- 注释不误报", () => {
  const sql = `DO $$
BEGIN
  -- 示例：CREATE INDEX i ON sys_user (username);
  NULL;
END $$;`;
  expectClean(sql);
});

test("allow-ddl-in-do 必须带原因且只作用于紧邻块", () => {
  const noReason = `-- migration-safety: allow-ddl-in-do
DO $$ BEGIN CREATE INDEX i ON sys_operation_log (username); END $$;`;
  assert.equal(analyzeMigration(noReason).violations.length, 1);

  const twoBlocks = `-- migration-safety: allow-ddl-in-do 临时运维
DO $$ BEGIN CREATE INDEX i ON sys_operation_log (username); END $$;
DO $$ BEGIN CREATE INDEX j ON sys_operation_log (username); END $$;`;
  assert.equal(analyzeMigration(twoBlocks).violations.length, 1);
});

test("字符串里的 allow-ddl-in-do 不生效", () => {
  const sql = `DO $$ BEGIN RAISE NOTICE '-- migration-safety: allow-ddl-in-do 伪造'; CREATE INDEX i ON sys_operation_log (username); END $$;`;
  assert.equal(analyzeMigration(sql).violations.length, 1);
});

test("DO 块里 format 拼接表名 fail-closed", () => {
  const sql = `DO $$ BEGIN EXECUTE format('ALTER TABLE %I ALTER COLUMN msg TYPE varchar(4096)', 'sys_operation_log'); END $$;`;
  assert.equal(analyzeMigration(sql).violations.length, 1);
});

test("未闭合 DO 块必须失败", () => {
  const sql = `DO $$ BEGIN CREATE INDEX i ON sys_operation_log (username);`;
  assert.equal(
    analyzeMigration(sql).violations[0].rule,
    "unclosed-dollar-block",
  );
});

test("extractDollarBlocks 跳过注释/字符串里的 $$", () => {
  assert.equal(extractDollarBlocks("-- DO $$ x $$\nSELECT 1;").length, 0);
  assert.equal(extractDollarBlocks("SELECT 'DO $$ x $$';").length, 0);
});

test("WAIVERS 的 addedAt 不能是未来日期", () => {
  const { errors } = validateWaiverMetadata(
    {
      x: {
        rules: [],
        reason: "test",
        appliedIn: ["dev", "itest"],
        addedAt: "2027-01-01",
      },
    },
    Date.parse("2026-11-13"),
  );
  assert.ok(errors.some((item) => item.includes("未来日期")));
});

test("新增规则：无 DEFAULT 的 NOT NULL 新列", () => {
  expectViolation(
    "ALTER TABLE sys_user ADD COLUMN flag boolean NOT NULL;",
    "add-column-not-null-no-default",
  );
  expectClean(
    "ALTER TABLE sys_user ADD COLUMN flag boolean NOT NULL DEFAULT false;",
  );
  // 生成列的 NOT NULL 由表达式决定，不算该规则
  const generated = analyzeMigration(
    'ALTER TABLE sys_user ADD COLUMN "name_search" text GENERATED ALWAYS AS ((username)::text) STORED NOT NULL;',
  );
  assert.ok(
    !generated.violations.some(
      (item) => item.rule === "add-column-not-null-no-default",
    ),
  );
});

test("新增规则：易变默认值整表重写", () => {
  expectViolation(
    "ALTER TABLE sys_user ADD COLUMN token uuid DEFAULT gen_random_uuid();",
    "add-column-volatile-default",
  );
  expectClean(
    "ALTER TABLE sys_user ADD COLUMN created_at timestamptz DEFAULT now();",
  );
});

test("新增规则：REINDEX / LOCK TABLE / TRUNCATE", () => {
  expectViolation("REINDEX TABLE sys_operation_log;", "reindex-nonconcurrent");
  expectClean("REINDEX TABLE CONCURRENTLY sys_operation_log;");
  expectViolation(
    "LOCK TABLE sys_user IN ACCESS EXCLUSIVE MODE;",
    "lock-table",
  );
  expectViolation("TRUNCATE sys_operation_log;", "truncate-table");
});

test("表名解析：LOCK / TRUNCATE / REINDEX", () => {
  assert.deepEqual(targetTables("LOCK TABLE sys_user IN ACCESS EXCLUSIVE MODE"), [
    "sys_user",
  ]);
  assert.deepEqual(targetTables("TRUNCATE TABLE ONLY sys_operation_log CASCADE"), [
    "sys_operation_log",
  ]);
  assert.deepEqual(targetTables("REINDEX TABLE CONCURRENTLY public.sys_user"), [
    "sys_user",
  ]);
});

test("表名解析：DROP TABLE 与 DELETE FROM", () => {
  assert.deepEqual(targetTables("DROP TABLE sys_post"), ["sys_post"]);
  assert.deepEqual(
    targetTables('DROP TABLE IF EXISTS "public"."sys_config", sys_notice CASCADE'),
    ["sys_config", "sys_notice"],
  );
  assert.deepEqual(
    targetTables("DELETE FROM ONLY public.sys_operation_log WHERE id > 0"),
    ["sys_operation_log"],
  );
});

test("破坏性规则不看表大小：DROP TABLE / DROP COLUMN / DELETE FROM 一律违规", () => {
  // 这三张表都不在 LARGE_TABLES 里，仍必须拦截：数据丢失不可回滚
  expectViolation("DROP TABLE sys_post;", "drop-table");
  expectViolation("ALTER TABLE sys_config DROP COLUMN deleted;", "drop-column");
  expectViolation("DELETE FROM sys_login_info WHERE deleted = true;", "delete-from");
});

test("破坏性规则可按迁移精确豁免", () => {
  const { violations, usedRules } = analyzeMigration("DROP TABLE sys_post;", {
    rules: ["drop-table"],
    reason: "测试用：已确认备份",
  });
  assert.equal(violations.length, 0);
  assert.deepEqual([...usedRules], ["drop-table"]);
});

test("DROP INDEX / DROP CONSTRAINT / DROP DEFAULT 不算破坏性数据丢失", () => {
  expectClean("DROP INDEX IF EXISTS sys_user_email_idx;");
  expectClean("ALTER TABLE sys_user DROP CONSTRAINT sys_user_pkey;");
  expectClean("ALTER TABLE sys_user ALTER COLUMN username DROP DEFAULT;");
  expectClean("ALTER TABLE sys_user ALTER COLUMN username DROP NOT NULL;");
});

test("DO 块内 DROP TABLE / 动态 DELETE 也要拦截", () => {
  const dropped = analyzeMigration("DO $$ BEGIN DROP TABLE sys_post; END $$;");
  assert.ok(dropped.violations.some((item) => item.rule === "drop-table"));

  // format() 拼接表名时解析不出目标，必须 fail-closed
  const dynamic = analyzeMigration(
    "DO $$ BEGIN EXECUTE format('DELETE FROM %I', 'sys_operation_log'); END $$;",
  );
  assert.ok(dynamic.violations.some((item) => item.rule === "delete-from"));
});

test("同迁移新建的表也不能豁免破坏性规则", () => {
  const { violations } = analyzeMigration(
    "CREATE TABLE tmp_backfill (id BIGINT); DROP TABLE tmp_backfill;",
  );
  assert.ok(violations.some((item) => item.rule === "drop-table"));
});

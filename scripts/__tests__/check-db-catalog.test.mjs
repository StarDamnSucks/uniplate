/**
 * @file 原生对象契约门禁的单测
 *
 * 目的是兜住「门禁本身失效」：外键检查只比约束名/来源表/目标表时，
 * 把 ON DELETE 从 SET NULL 改成 CASCADE 仍会全绿。
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const checks = JSON.parse(
  fs.readFileSync(
    path.resolve(
      import.meta.dirname,
      "../../packages/database/contract/native-objects.json",
    ),
    "utf8",
  ),
);

test("原生对象清单应包含 89 项", () => {
  assert.equal(checks.length, 89);
});

test("外键清单应覆盖 sys_user.dept_id（删除部门时置空）", () => {
  const spec = checks.find(
    (check) => check.name === "foreign key sys_user_dept_id_fkey",
  );
  assert.ok(spec, "缺少 sys_user_dept_id_fkey 外键规格");
  assert.match(spec.sql, /confdeltype = 'n'/);
  assert.match(spec.sql, /contype = 'f'/);
  assert.match(spec.sql, /convalidated/);
});

test("关系表外键必须是 RESTRICT，防止级联静默删关系", () => {
  const relationSpecs = checks.filter((check) =>
    /^foreign key sys_(user_role|role_menu|role_dept)_/.test(check.name),
  );
  assert.equal(relationSpecs.length, 6);
  for (const spec of relationSpecs) {
    assert.match(spec.sql, /confdeltype = 'r'/, `${spec.name} 应为 RESTRICT（r）`);
  }
});

test("索引检查必须断言 valid/ready 或定义片段", () => {
  const indexes = checks.filter(
    (check) => check.name.startsWith("index ") && !check.name.endsWith(" valid"),
  );
  assert.ok(indexes.length > 0);
  assert.ok(
    indexes.every(
      (check) =>
        check.sql.includes("pg_indexes") ||
        check.sql.includes("indisvalid") ||
        check.sql.includes("indexdef"),
    ),
  );
});

test("每条原生对象检查必须是单条只读 SQL", () => {
  for (const check of checks) {
    assert.match(check.sql, /^\s*(SELECT|WITH)\b/i, check.name);
    assert.equal(check.sql.includes(";"), false, check.name);
  }
});

test("只读断言应拦截 CTE 写操作、setval 与 SELECT INTO", async () => {
  const { assertReadOnlySql } = await import(
    "../../packages/database/scripts/lib/sql-readonly.mjs"
  );

  assert.doesNotThrow(() =>
    assertReadOnlySql(
      "WITH x AS (SELECT 1 AS a) SELECT * FROM x WHERE a = 'UPDATE'",
    ),
  );
  assert.throws(() =>
    assertReadOnlySql("WITH d AS (DELETE FROM sys_user RETURNING *) SELECT * FROM d"),
  );
  assert.throws(() => assertReadOnlySql("SELECT setval('s', 1)"));
  assert.throws(() => assertReadOnlySql("SELECT * INTO backup FROM sys_user"));
  assert.throws(() =>
    assertReadOnlySql("SELECT 1; DELETE FROM sys_user"),
  );
});

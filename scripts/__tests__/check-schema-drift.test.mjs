/**
 * @file schema 漂移门禁单测
 */
import assert from "node:assert/strict";
import test from "node:test";

import { hasDrift } from "../check-schema-drift.mjs";

test("空输出与空迁移注释不算漂移", () => {
  assert.equal(hasDrift(""), false);
  assert.equal(hasDrift("  \n"), false);
  assert.equal(hasDrift("-- This is an empty migration.\n"), false);
});

test("真实列变更算漂移", () => {
  assert.equal(
    hasDrift(
      'ALTER TABLE "sys_operation_log" ALTER COLUMN "username" SET DATA TYPE VARCHAR(128);',
    ),
    true,
  );
});

test("多动作语句中的任一漂移都不能被吞", () => {
  assert.equal(
    hasDrift(
      'ALTER TABLE "sys_operation_log" ADD COLUMN "temp_probe" VARCHAR(16), ALTER COLUMN "username" SET DATA TYPE VARCHAR(128);',
    ),
    true,
  );
});

test("原生索引缺失也算漂移（不做子串 ignore）", () => {
  assert.equal(
    hasDrift('CREATE INDEX "sys_user_username_trgm_idx" ON "sys_user" ("username_search");'),
    true,
  );
});

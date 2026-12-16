-- issue #32：用户列表热路径（deleted_at + dept_id + status + create_time）缺少复合部分索引。
-- 本地 100 万行数据集实测 P95（详见 PR 对比数据）：
--   dept+status 列表 23.1ms -> 5.2ms；dept 范围分页 count 84~89ms -> 6~9ms。
-- EXPLAIN 显示列表走 Index Scan、count 走 Index Only Scan 命中本索引。
--
-- sys_user 属于 LARGE_TABLES：生产/大库必须先按 scripts/check-migration-safety.mjs
-- 的「大表索引」流程在事务外执行
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_user_dept_status_time_active_idx"
--     ON "sys_user" ("dept_id", "status", "create_time" DESC, "user_id" DESC)
--     WHERE "deleted_at" IS NULL;
-- 预建索引后本迁移中的 IF NOT EXISTS 为 no-op；空库/小库则直接建索引。
CREATE INDEX IF NOT EXISTS "sys_user_dept_status_time_active_idx"
  ON "sys_user" ("dept_id", "status", "create_time" DESC, "user_id" DESC)
  WHERE "deleted_at" IS NULL;

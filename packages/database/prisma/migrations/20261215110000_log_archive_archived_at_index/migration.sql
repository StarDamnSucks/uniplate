-- 归档表按 archived_at 清理：没有索引时每批
-- `ORDER BY archived_at LIMIT n` 都会退化为全表扫描 + 排序，
-- 归档表越大清理越慢，最终拖垮每日保留任务。
--
-- sys_operation_log_archive / sys_login_info_archive 属于 LARGE_TABLES：
-- 生产/大库必须先按 scripts/check-migration-safety.mjs 的「大表索引」流程
-- 在事务外执行
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_archive_archived_at_idx"
--     ON "sys_operation_log_archive"("archived_at");
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_archive_archived_at_idx"
--     ON "sys_login_info_archive"("archived_at");
-- 预建索引后本迁移中的 IF NOT EXISTS 为 no-op；空库/小库则直接建索引。
CREATE INDEX IF NOT EXISTS "sys_operation_log_archive_archived_at_idx"
  ON "sys_operation_log_archive"("archived_at");

CREATE INDEX IF NOT EXISTS "sys_login_info_archive_archived_at_idx"
  ON "sys_login_info_archive"("archived_at");

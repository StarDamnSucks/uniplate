-- #188：日志列表按数据权限过滤时缺少可用的复合索引（来源 #181 数据库专项审查）。
--
-- 查询形状（Prisma 生成，按参数化 SQL 实测）：
--   sys_operation_log: WHERE dept_id IN (...) 或 user_id = ?
--     ORDER BY operation_time DESC, operation_id DESC LIMIT n OFFSET m；count 同 WHERE
--   sys_login_info:    WHERE username IN (...)
--     ORDER BY login_time DESC, info_id DESC LIMIT n OFFSET m；count 同 WHERE
--
-- 本地合成数据集（50 万操作日志 / 30 万登录日志，500 用户、50 部门）上的
-- EXPLAIN (ANALYZE, BUFFERS)：
--   count dept 5 个部门   56.0ms Seq Scan        -> 6.7ms Index Only Scan
--   count dept 单部门    53.1ms Seq Scan        -> 1.3ms Index Only Scan
--   count user_id        18.8ms Parallel Seq    -> 0.18ms Index Only Scan
--   count username 5 人  32.4ms trgm Bitmap Scan -> 0.46ms Index Only Scan
--   「仅本人」列表、单用户名列表：Index Scan 直接满足排序，不再 Sort。
--
-- sys_operation_log / sys_login_info 属于 LARGE_TABLES：生产/大库必须先按
-- scripts/check-migration-safety.mjs 的「大表索引」流程在事务外并发预建
-- （登记于 packages/database/scripts/lib/prebuild-indexes.mjs，统一 migrate
-- 入口会自动执行）：
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS ...
-- 预建索引后本迁移中的 IF NOT EXISTS 为 no-op；空库/小库则直接建索引。
CREATE INDEX IF NOT EXISTS "sys_operation_log_dept_time_id_idx"
  ON "sys_operation_log" ("dept_id", "operation_time" DESC, "operation_id" DESC);

CREATE INDEX IF NOT EXISTS "sys_operation_log_user_time_id_idx"
  ON "sys_operation_log" ("user_id", "operation_time" DESC, "operation_id" DESC);

CREATE INDEX IF NOT EXISTS "sys_login_info_username_time_id_idx"
  ON "sys_login_info" ("username", "login_time" DESC, "info_id" DESC);

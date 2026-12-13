-- 归档表：补充 archived_at 并裁掉无读取路径的索引
--
-- 背景（L29）：
--   1. 归档表只有业务时间列（operation_time / login_time），无法区分「业务发生时间」
--      与「搬入归档的时间」，审计取证时缺少迁移时间线。
--   2. username 索引在归档表上没有读取路径（应用不读归档表，取证查询通常先按
--      时间范围收窄，再按用户名过滤），属于纯写放大，予以删除。
--
-- 保留 operation_time / login_time 索引：取证查询的时间范围条件仍会用到。

ALTER TABLE "sys_operation_log_archive"
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "sys_login_info_archive"
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- 归档 SQL 显式列出业务列，archived_at 走默认值（即实际搬移时间）
DROP INDEX IF EXISTS "sys_operation_log_archive_username_idx";
DROP INDEX IF EXISTS "sys_login_info_archive_username_idx";

-- 日志单列索引与复合/trgm 索引重复，删除以降低写入放大。
DROP INDEX IF EXISTS "sys_operation_log_status_idx";
DROP INDEX IF EXISTS "sys_operation_log_business_type_idx";
DROP INDEX IF EXISTS "sys_operation_log_username_idx";
DROP INDEX IF EXISTS "sys_operation_log_request_module_idx";
DROP INDEX IF EXISTS "sys_operation_log_operator_ip_idx";
DROP INDEX IF EXISTS "sys_login_info_status_idx";
DROP INDEX IF EXISTS "sys_login_info_username_idx";

-- 分页列表稳定排序：软删除过滤 + 时间倒序 + ID tiebreaker。
-- 当前数据量小，使用普通 CREATE INDEX；生产大表应在事务外使用 CONCURRENTLY。
CREATE INDEX IF NOT EXISTS "sys_user_create_time_active_idx"
  ON "sys_user" ("create_time" DESC, "user_id" DESC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "sys_notice_create_time_active_idx"
  ON "sys_notice" ("create_time" DESC, "notice_id" DESC)
  WHERE "deleted_at" IS NULL;

CREATE INDEX IF NOT EXISTS "sys_config_create_time_active_idx"
  ON "sys_config" ("create_time" DESC, "config_id" DESC)
  WHERE "deleted_at" IS NULL;

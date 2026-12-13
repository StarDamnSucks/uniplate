-- 删除与分页部分索引重叠的 notice 单列索引
DROP INDEX IF EXISTS "sys_notice_create_time_idx";

-- 日志列表按 (time DESC, id DESC) 稳定排序，单列时间索引由复合索引覆盖
DROP INDEX IF EXISTS "sys_login_info_login_time_idx";
DROP INDEX IF EXISTS "sys_operation_log_operation_time_idx";

CREATE INDEX IF NOT EXISTS "sys_login_info_time_id_idx"
  ON "sys_login_info" ("login_time" DESC, "info_id" DESC);

CREATE INDEX IF NOT EXISTS "sys_operation_log_time_id_idx"
  ON "sys_operation_log" ("operation_time" DESC, "operation_id" DESC);

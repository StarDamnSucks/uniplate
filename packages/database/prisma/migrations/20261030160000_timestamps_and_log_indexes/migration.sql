-- 统一使用带时区时间，并为审计时间补默认值/非空约束
ALTER TABLE "sys_config" ALTER COLUMN create_time TYPE timestamptz(3) USING create_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_config" ALTER COLUMN update_time TYPE timestamptz(3) USING update_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_config" ALTER COLUMN deleted_at TYPE timestamptz(3) USING deleted_at AT TIME ZONE 'UTC';

ALTER TABLE "sys_dept" ALTER COLUMN create_time TYPE timestamptz(3) USING create_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_dept" ALTER COLUMN update_time TYPE timestamptz(3) USING update_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_dept" ALTER COLUMN deleted_at TYPE timestamptz(3) USING deleted_at AT TIME ZONE 'UTC';

ALTER TABLE "sys_menu" ALTER COLUMN create_time TYPE timestamptz(3) USING create_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_menu" ALTER COLUMN update_time TYPE timestamptz(3) USING update_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_menu" ALTER COLUMN deleted_at TYPE timestamptz(3) USING deleted_at AT TIME ZONE 'UTC';

ALTER TABLE "sys_notice" ALTER COLUMN create_time TYPE timestamptz(3) USING create_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_notice" ALTER COLUMN update_time TYPE timestamptz(3) USING update_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_notice" ALTER COLUMN deleted_at TYPE timestamptz(3) USING deleted_at AT TIME ZONE 'UTC';

ALTER TABLE "sys_role" ALTER COLUMN create_time TYPE timestamptz(3) USING create_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_role" ALTER COLUMN update_time TYPE timestamptz(3) USING update_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_role" ALTER COLUMN deleted_at TYPE timestamptz(3) USING deleted_at AT TIME ZONE 'UTC';

ALTER TABLE "sys_user" ALTER COLUMN create_time TYPE timestamptz(3) USING create_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_user" ALTER COLUMN update_time TYPE timestamptz(3) USING update_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_user" ALTER COLUMN deleted_at TYPE timestamptz(3) USING deleted_at AT TIME ZONE 'UTC';
ALTER TABLE "sys_user" ALTER COLUMN login_date TYPE timestamptz(3) USING login_date AT TIME ZONE 'UTC';

ALTER TABLE "sys_login_info" ALTER COLUMN login_time TYPE timestamptz(3) USING login_time AT TIME ZONE 'UTC';
ALTER TABLE "sys_operation_log" ALTER COLUMN operation_time TYPE timestamptz(3) USING operation_time AT TIME ZONE 'UTC';

-- 历史数据回填审计时间
UPDATE "sys_config" SET create_time = COALESCE(create_time, update_time, now()), update_time = COALESCE(update_time, create_time, now()) WHERE create_time IS NULL OR update_time IS NULL;
UPDATE "sys_dept" SET create_time = COALESCE(create_time, update_time, now()), update_time = COALESCE(update_time, create_time, now()) WHERE create_time IS NULL OR update_time IS NULL;
UPDATE "sys_menu" SET create_time = COALESCE(create_time, update_time, now()), update_time = COALESCE(update_time, create_time, now()) WHERE create_time IS NULL OR update_time IS NULL;
UPDATE "sys_notice" SET create_time = COALESCE(create_time, update_time, now()), update_time = COALESCE(update_time, create_time, now()) WHERE create_time IS NULL OR update_time IS NULL;
UPDATE "sys_role" SET create_time = COALESCE(create_time, update_time, now()), update_time = COALESCE(update_time, create_time, now()) WHERE create_time IS NULL OR update_time IS NULL;
UPDATE "sys_user" SET create_time = COALESCE(create_time, update_time, now()), update_time = COALESCE(update_time, create_time, now()) WHERE create_time IS NULL OR update_time IS NULL;
UPDATE "sys_login_info" SET login_time = COALESCE(login_time, now()) WHERE login_time IS NULL;

ALTER TABLE "sys_config" ALTER COLUMN create_time SET DEFAULT now(), ALTER COLUMN create_time SET NOT NULL, ALTER COLUMN update_time SET DEFAULT now(), ALTER COLUMN update_time SET NOT NULL;
ALTER TABLE "sys_dept" ALTER COLUMN create_time SET DEFAULT now(), ALTER COLUMN create_time SET NOT NULL, ALTER COLUMN update_time SET DEFAULT now(), ALTER COLUMN update_time SET NOT NULL;
ALTER TABLE "sys_menu" ALTER COLUMN create_time SET DEFAULT now(), ALTER COLUMN create_time SET NOT NULL, ALTER COLUMN update_time SET DEFAULT now(), ALTER COLUMN update_time SET NOT NULL;
ALTER TABLE "sys_notice" ALTER COLUMN create_time SET DEFAULT now(), ALTER COLUMN create_time SET NOT NULL, ALTER COLUMN update_time SET DEFAULT now(), ALTER COLUMN update_time SET NOT NULL;
ALTER TABLE "sys_role" ALTER COLUMN create_time SET DEFAULT now(), ALTER COLUMN create_time SET NOT NULL, ALTER COLUMN update_time SET DEFAULT now(), ALTER COLUMN update_time SET NOT NULL;
ALTER TABLE "sys_user" ALTER COLUMN create_time SET DEFAULT now(), ALTER COLUMN create_time SET NOT NULL, ALTER COLUMN update_time SET DEFAULT now(), ALTER COLUMN update_time SET NOT NULL;
ALTER TABLE "sys_login_info" ALTER COLUMN login_time SET DEFAULT now(), ALTER COLUMN login_time SET NOT NULL;

-- 单列 deleted_at 索引选择性极低，移除；查询统一由业务索引 + deleted_at IS NULL 过滤
DROP INDEX IF EXISTS "sys_config_deleted_at_idx";
DROP INDEX IF EXISTS "sys_dept_deleted_at_idx";
DROP INDEX IF EXISTS "sys_menu_deleted_at_idx";
DROP INDEX IF EXISTS "sys_notice_deleted_at_idx";
DROP INDEX IF EXISTS "sys_role_deleted_at_idx";
DROP INDEX IF EXISTS "sys_user_deleted_at_idx";

-- 日志模糊查询：LIKE '%keyword%' 无法使用普通 btree，改用 pg_trgm GIN
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "sys_operation_log_request_module_trgm_idx"
  ON "sys_operation_log" USING gin ("request_module" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "sys_operation_log_username_trgm_idx"
  ON "sys_operation_log" USING gin ("username" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "sys_operation_log_operator_ip_trgm_idx"
  ON "sys_operation_log" USING gin ("operator_ip" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "sys_login_info_username_trgm_idx"
  ON "sys_login_info" USING gin ("username" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "sys_login_info_ip_address_trgm_idx"
  ON "sys_login_info" USING gin ("ip_address" gin_trgm_ops);

-- 日志常用筛选 + 时间排序的复合索引
CREATE INDEX IF NOT EXISTS "sys_operation_log_status_time_idx"
  ON "sys_operation_log" ("status", "operation_time" DESC);
CREATE INDEX IF NOT EXISTS "sys_operation_log_business_time_idx"
  ON "sys_operation_log" ("business_type", "operation_time" DESC);
CREATE INDEX IF NOT EXISTS "sys_login_info_status_time_idx"
  ON "sys_login_info" ("status", "login_time" DESC);

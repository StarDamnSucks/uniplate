CREATE TABLE "sys_operation_log_archive" (
  "operation_id" BIGINT NOT NULL,
  "business_type" SMALLINT NOT NULL DEFAULT 0,
  "request_method" SMALLINT NOT NULL DEFAULT 0,
  "request_module" VARCHAR(64) NOT NULL DEFAULT '',
  "request_url" VARCHAR(512) NOT NULL DEFAULT '',
  "called_method" VARCHAR(128) NOT NULL DEFAULT '',
  "operator_type" SMALLINT NOT NULL DEFAULT 0,
  "user_id" BIGINT DEFAULT 0,
  "username" VARCHAR(64) NOT NULL DEFAULT '',
  "operator_ip" VARCHAR(128) NOT NULL DEFAULT '',
  "operator_location" VARCHAR(256) DEFAULT '',
  "dept_id" BIGINT DEFAULT 0,
  "dept_name" VARCHAR(64) NOT NULL DEFAULT '',
  "operation_param" TEXT DEFAULT '',
  "operation_result" TEXT DEFAULT '',
  "status" SMALLINT NOT NULL DEFAULT 1,
  "error_stack" TEXT DEFAULT '',
  "cost_time" INTEGER NOT NULL DEFAULT 0,
  "operation_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sys_operation_log_archive_pkey" PRIMARY KEY ("operation_id")
);

CREATE INDEX "sys_operation_log_archive_operation_time_idx"
  ON "sys_operation_log_archive" ("operation_time");
CREATE INDEX "sys_operation_log_archive_username_idx"
  ON "sys_operation_log_archive" ("username");

CREATE TABLE "sys_login_info_archive" (
  "info_id" BIGINT NOT NULL,
  "username" VARCHAR(64) NOT NULL DEFAULT '',
  "ip_address" VARCHAR(128) NOT NULL DEFAULT '',
  "login_location" VARCHAR(255) NOT NULL DEFAULT '',
  "browser" VARCHAR(200) NOT NULL DEFAULT '',
  "operation_system" VARCHAR(200) NOT NULL DEFAULT '',
  "status" SMALLINT NOT NULL DEFAULT 0,
  "msg" VARCHAR(255) NOT NULL DEFAULT '',
  "login_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "sys_login_info_archive_pkey" PRIMARY KEY ("info_id")
);

CREATE INDEX "sys_login_info_archive_login_time_idx"
  ON "sys_login_info_archive" ("login_time");
CREATE INDEX "sys_login_info_archive_username_idx"
  ON "sys_login_info_archive" ("username");

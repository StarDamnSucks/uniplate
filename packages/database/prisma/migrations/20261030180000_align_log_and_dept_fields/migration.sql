-- 部门联系电话与用户手机号长度对齐
ALTER TABLE "sys_dept" ALTER COLUMN "phone" TYPE VARCHAR(18);

-- 操作日志用户名/部门名始终有值，收紧非空约束
UPDATE "sys_operation_log" SET "username" = '' WHERE "username" IS NULL;
UPDATE "sys_operation_log" SET "dept_name" = '' WHERE "dept_name" IS NULL;
ALTER TABLE "sys_operation_log"
  ALTER COLUMN "username" SET DEFAULT '',
  ALTER COLUMN "username" SET NOT NULL,
  ALTER COLUMN "dept_name" SET DEFAULT '',
  ALTER COLUMN "dept_name" SET NOT NULL;

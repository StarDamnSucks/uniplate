-- 软删除后允许复用唯一键：将全局唯一索引改为部分唯一索引（仅未删除记录）
-- 与 sys_dept 的 sys_dept_parent_name_unique 保持一致

DROP INDEX IF EXISTS "sys_config_configKey_key";
CREATE UNIQUE INDEX "sys_config_config_key_active_key"
  ON "sys_config"("configKey") WHERE "deleted_at" IS NULL;

DROP INDEX IF EXISTS "sys_post_postCode_key";
CREATE UNIQUE INDEX "sys_post_post_code_active_key"
  ON "sys_post"("postCode") WHERE "deleted_at" IS NULL;

DROP INDEX IF EXISTS "sys_role_role_key_key";
CREATE UNIQUE INDEX "sys_role_role_key_active_key"
  ON "sys_role"("role_key") WHERE "deleted_at" IS NULL;

DROP INDEX IF EXISTS "sys_user_username_key";
CREATE UNIQUE INDEX "sys_user_username_active_key"
  ON "sys_user"("username") WHERE "deleted_at" IS NULL;

-- 幂等补齐部门部分唯一索引（部分环境通过 db push 创建，可能缺失）
CREATE UNIQUE INDEX IF NOT EXISTS "sys_dept_parent_name_unique"
  ON "sys_dept"("parent_id", "deptName") WHERE "deleted_at" IS NULL;

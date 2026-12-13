-- 统一业务列命名为 snake_case（Prisma 模型字段保持不变）
ALTER TABLE "sys_config" RENAME COLUMN "configName" TO config_name;
ALTER TABLE "sys_config" RENAME COLUMN "configKey" TO config_key;
ALTER TABLE "sys_config" RENAME COLUMN "configOptions" TO config_options;
ALTER TABLE "sys_config" RENAME COLUMN "configValue" TO config_value;
ALTER TABLE "sys_config" RENAME COLUMN "isAllowChange" TO is_allow_change;

ALTER TABLE "sys_dept" RENAME COLUMN "deptName" TO dept_name;
ALTER TABLE "sys_dept" RENAME COLUMN "leaderName" TO leader_name;

ALTER TABLE "sys_menu" RENAME COLUMN "menuName" TO menu_name;

ALTER TABLE "sys_notice" RENAME COLUMN "noticeTitle" TO notice_title;
ALTER TABLE "sys_notice" RENAME COLUMN "noticeContent" TO notice_content;

ALTER TABLE "sys_role" RENAME COLUMN "roleName" TO role_name;

ALTER TABLE "sys_operation_log" RENAME COLUMN "deptName" TO dept_name;

-- 负责人只保留自由文本快照，移除未使用的 leader_id 关系
ALTER TABLE "sys_dept" DROP CONSTRAINT IF EXISTS "sys_dept_leader_id_fkey";
ALTER TABLE "sys_dept" DROP COLUMN "leader_id";

-- 用户类型与 is_admin 语义重复，统一使用 is_admin
ALTER TABLE "sys_user" DROP COLUMN "user_type";

-- 日志用户名与 sys_user.username 对齐，避免长用户名被截断
ALTER TABLE "sys_login_info" ALTER COLUMN username TYPE VARCHAR(64);
ALTER TABLE "sys_operation_log" ALTER COLUMN username TYPE VARCHAR(64);

-- 枚举/范围约束，防止脚本或后台任务写入非法值
ALTER TABLE "sys_user"
  ADD CONSTRAINT "sys_user_status_check" CHECK (status IN (0, 1));
ALTER TABLE "sys_dept"
  ADD CONSTRAINT "sys_dept_status_check" CHECK (status IN (0, 1)),
  ADD CONSTRAINT "sys_dept_parent_id_check" CHECK (parent_id >= 0),
  ADD CONSTRAINT "sys_dept_order_num_check" CHECK (order_num >= 0);
ALTER TABLE "sys_menu"
  ADD CONSTRAINT "sys_menu_status_check" CHECK (status IN (0, 1)),
  ADD CONSTRAINT "sys_menu_type_check" CHECK (menu_type IN (0, 1, 2)),
  ADD CONSTRAINT "sys_menu_parent_id_check" CHECK (parent_id >= 0),
  ADD CONSTRAINT "sys_menu_order_num_check" CHECK (order_num >= 0);
ALTER TABLE "sys_notice"
  ADD CONSTRAINT "sys_notice_status_check" CHECK (status IN (0, 1)),
  ADD CONSTRAINT "sys_notice_type_check" CHECK (notice_type IN (1, 2));
ALTER TABLE "sys_role"
  ADD CONSTRAINT "sys_role_status_check" CHECK (status IN (0, 1)),
  ADD CONSTRAINT "sys_role_data_scope_check" CHECK (data_scope BETWEEN 1 AND 5),
  ADD CONSTRAINT "sys_role_sort_check" CHECK (role_sort >= 0);
ALTER TABLE "sys_operation_log"
  ADD CONSTRAINT "sys_operation_log_status_check" CHECK (status IN (0, 1)),
  ADD CONSTRAINT "sys_operation_log_business_type_check" CHECK (business_type >= 0),
  ADD CONSTRAINT "sys_operation_log_request_method_check" CHECK (request_method BETWEEN 0 AND 4),
  ADD CONSTRAINT "sys_operation_log_cost_time_check" CHECK (cost_time >= 0);
ALTER TABLE "sys_login_info"
  ADD CONSTRAINT "sys_login_info_status_check" CHECK (status IN (0, 1));

-- 权限标识不允许重复（仅未删除且非空记录）
CREATE UNIQUE INDEX "sys_menu_permission_active_key"
  ON "sys_menu"("permission")
  WHERE "permission" IS NOT NULL AND "permission" <> '' AND "deleted_at" IS NULL;

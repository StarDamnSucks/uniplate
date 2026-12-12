-- 迁移：从 deleted 布尔值迁移到 deleted_at 时间戳
--
-- 背景：
--   初始迁移使用 `deleted BOOLEAN` 作为软删除标记，
--   后续 schema 统一改为 `deleted_at TIMESTAMP(3)`（NULL=未删除）。
--   此迁移填补 migration 链中缺失的一环，
--   在 `20260704214500_add_dept_unique_index` 之前执行。
--
-- 变更：
--   1. 为业务表添加 `deleted_at` 列并迁移数据
--   2. 日志表（不再使用软删除）物理删除已标记删除的记录
--   3. 删除所有表的 `deleted` 列

-- ── 业务表：deleted → deleted_at（保留数据） ──

-- sys_config
ALTER TABLE "sys_config" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_config" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_config" DROP COLUMN "deleted";

-- sys_dept
ALTER TABLE "sys_dept" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_dept" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_dept" DROP COLUMN "deleted";

-- sys_menu
ALTER TABLE "sys_menu" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_menu" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_menu" DROP COLUMN "deleted";
-- is_button 已从 schema 移除（改用 menu_type=2 标识按钮）
ALTER TABLE "sys_menu" DROP COLUMN IF EXISTS "is_button";

-- sys_notice
ALTER TABLE "sys_notice" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_notice" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_notice" DROP COLUMN "deleted";
-- 同步 schema：creator_id 从 NOT NULL 改为 nullable
ALTER TABLE "sys_notice" ALTER COLUMN "creator_id" DROP NOT NULL;

-- sys_post
ALTER TABLE "sys_post" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_post" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_post" DROP COLUMN "deleted";

-- sys_role
ALTER TABLE "sys_role" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_role" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_role" DROP COLUMN "deleted";

-- sys_user
ALTER TABLE "sys_user" ADD COLUMN "deleted_at" TIMESTAMP(3);
UPDATE "sys_user" SET "deleted_at" = NOW() WHERE "deleted" = true;
ALTER TABLE "sys_user" DROP COLUMN "deleted";

-- ── 日志表：物理删除已标记的记录（不再使用软删除） ──

-- sys_login_info
DELETE FROM "sys_login_info" WHERE "deleted" = true;
ALTER TABLE "sys_login_info" DROP COLUMN "deleted";

-- sys_operation_log
DELETE FROM "sys_operation_log" WHERE "deleted" = true;
ALTER TABLE "sys_operation_log" DROP COLUMN "deleted";


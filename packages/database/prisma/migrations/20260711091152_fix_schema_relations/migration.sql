/*
  Warnings:

  - The primary key for the `sys_config` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - You are about to alter the column `status` on the `sys_dept` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_login_info` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `menu_type` on the `sys_menu` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_menu` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - The primary key for the `sys_notice` table will be changed. If it partially fails, the table could be left without primary key constraint.
  - You are about to alter the column `notice_type` on the `sys_notice` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_notice` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `business_type` on the `sys_operation_log` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `request_method` on the `sys_operation_log` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `operator_type` on the `sys_operation_log` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_operation_log` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_post` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `data_scope` on the `sys_role` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_role` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `user_type` on the `sys_user` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `sex` on the `sys_user` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - You are about to alter the column `status` on the `sys_user` table. The data in that column could be lost. The data in that column will be cast from `Integer` to `SmallInt`.
  - A unique constraint covering the columns `[postCode]` on the table `sys_post` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[role_key]` on the table `sys_role` will be added. If there are existing duplicate values, this will fail.
  - A unique constraint covering the columns `[username]` on the table `sys_user` will be added. If there are existing duplicate values, this will fail.
  - Made the column `data_scope` on table `sys_role` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable: config_id SERIAL → BIGINT (BIGSERIAL is not a real ALTER type)
ALTER TABLE "sys_config" DROP CONSTRAINT "sys_config_pkey",
ALTER COLUMN "config_id" SET DATA TYPE BIGINT,
ALTER COLUMN "isAllowChange" SET DEFAULT true,
ADD CONSTRAINT "sys_config_pkey" PRIMARY KEY ("config_id");
ALTER SEQUENCE "sys_config_config_id_seq" AS BIGINT;

-- AlterTable
ALTER TABLE "sys_dept" ALTER COLUMN "status" SET DATA TYPE SMALLINT;

-- AlterTable
ALTER TABLE "sys_login_info" ALTER COLUMN "status" SET DATA TYPE SMALLINT;

-- AlterTable
ALTER TABLE "sys_menu" ADD COLUMN     "order_num" INTEGER NOT NULL DEFAULT 0,
ALTER COLUMN "menu_type" SET DATA TYPE SMALLINT,
ALTER COLUMN "status" SET DATA TYPE SMALLINT;

-- AlterTable: notice_id SERIAL → BIGINT (same pattern)
ALTER TABLE "sys_notice" DROP CONSTRAINT "sys_notice_pkey",
ALTER COLUMN "notice_id" SET DATA TYPE BIGINT,
ALTER COLUMN "notice_type" SET DATA TYPE SMALLINT,
ALTER COLUMN "status" SET DATA TYPE SMALLINT,
ALTER COLUMN "remark" DROP NOT NULL,
ADD CONSTRAINT "sys_notice_pkey" PRIMARY KEY ("notice_id");
ALTER SEQUENCE "sys_notice_notice_id_seq" AS BIGINT;

-- AlterTable
ALTER TABLE "sys_operation_log" ALTER COLUMN "business_type" SET DATA TYPE SMALLINT,
ALTER COLUMN "request_method" SET DATA TYPE SMALLINT,
ALTER COLUMN "operator_type" SET DATA TYPE SMALLINT,
ALTER COLUMN "operation_param" SET DATA TYPE TEXT,
ALTER COLUMN "operation_result" SET DATA TYPE TEXT,
ALTER COLUMN "status" SET DATA TYPE SMALLINT,
ALTER COLUMN "error_stack" SET DATA TYPE TEXT;

-- AlterTable
ALTER TABLE "sys_post" ALTER COLUMN "status" SET DEFAULT 1,
ALTER COLUMN "status" SET DATA TYPE SMALLINT;

-- AlterTable
ALTER TABLE "sys_role" ALTER COLUMN "data_scope" SET NOT NULL,
ALTER COLUMN "data_scope" SET DATA TYPE SMALLINT,
ALTER COLUMN "status" SET DEFAULT 1,
ALTER COLUMN "status" SET DATA TYPE SMALLINT;

-- AlterTable
ALTER TABLE "sys_user" ALTER COLUMN "user_type" SET DATA TYPE SMALLINT,
ALTER COLUMN "sex" SET DATA TYPE SMALLINT,
ALTER COLUMN "status" SET DATA TYPE SMALLINT;

-- CreateIndex
CREATE INDEX "sys_config_deleted_at_idx" ON "sys_config"("deleted_at");

-- CreateIndex
CREATE INDEX "sys_dept_parent_id_idx" ON "sys_dept"("parent_id");

-- CreateIndex
CREATE INDEX "sys_dept_order_num_idx" ON "sys_dept"("order_num");

-- CreateIndex
CREATE INDEX "sys_dept_deleted_at_idx" ON "sys_dept"("deleted_at");

-- CreateIndex
CREATE INDEX "sys_login_info_login_time_idx" ON "sys_login_info"("login_time");

-- CreateIndex
CREATE INDEX "sys_login_info_username_idx" ON "sys_login_info"("username");

-- CreateIndex
CREATE INDEX "sys_login_info_status_idx" ON "sys_login_info"("status");

-- CreateIndex
CREATE INDEX "sys_menu_parent_id_idx" ON "sys_menu"("parent_id");

-- CreateIndex
CREATE INDEX "sys_menu_order_num_idx" ON "sys_menu"("order_num");

-- CreateIndex
CREATE INDEX "sys_menu_status_menu_type_idx" ON "sys_menu"("status", "menu_type");

-- CreateIndex
CREATE INDEX "sys_menu_deleted_at_idx" ON "sys_menu"("deleted_at");

-- CreateIndex
CREATE INDEX "sys_notice_create_time_idx" ON "sys_notice"("create_time");

-- CreateIndex
CREATE INDEX "sys_notice_notice_type_idx" ON "sys_notice"("notice_type");

-- CreateIndex
CREATE INDEX "sys_notice_status_idx" ON "sys_notice"("status");

-- CreateIndex
CREATE INDEX "sys_notice_deleted_at_idx" ON "sys_notice"("deleted_at");

-- CreateIndex
CREATE INDEX "sys_operation_log_operation_time_idx" ON "sys_operation_log"("operation_time");

-- CreateIndex
CREATE INDEX "sys_operation_log_username_idx" ON "sys_operation_log"("username");

-- CreateIndex
CREATE INDEX "sys_operation_log_status_idx" ON "sys_operation_log"("status");

-- CreateIndex
CREATE INDEX "sys_operation_log_business_type_idx" ON "sys_operation_log"("business_type");

-- CreateIndex
CREATE INDEX "sys_operation_log_request_module_idx" ON "sys_operation_log"("request_module");

-- CreateIndex
CREATE INDEX "sys_operation_log_operator_ip_idx" ON "sys_operation_log"("operator_ip");

-- CreateIndex
CREATE UNIQUE INDEX "sys_post_postCode_key" ON "sys_post"("postCode");

-- CreateIndex
CREATE INDEX "sys_post_post_sort_idx" ON "sys_post"("post_sort");

-- CreateIndex
CREATE INDEX "sys_post_status_idx" ON "sys_post"("status");

-- CreateIndex
CREATE INDEX "sys_post_deleted_at_idx" ON "sys_post"("deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX "sys_role_role_key_key" ON "sys_role"("role_key");

-- CreateIndex
CREATE INDEX "sys_role_status_idx" ON "sys_role"("status");

-- CreateIndex
CREATE INDEX "sys_role_deleted_at_idx" ON "sys_role"("deleted_at");

-- CreateIndex
CREATE INDEX "sys_role_menu_menu_id_idx" ON "sys_role_menu"("menu_id");

-- CreateIndex
CREATE UNIQUE INDEX "sys_user_username_key" ON "sys_user"("username");

-- CreateIndex
CREATE INDEX "sys_user_dept_id_idx" ON "sys_user"("dept_id");

-- CreateIndex
CREATE INDEX "sys_user_post_id_idx" ON "sys_user"("post_id");

-- CreateIndex
CREATE INDEX "sys_user_status_idx" ON "sys_user"("status");

-- CreateIndex
CREATE INDEX "sys_user_deleted_at_idx" ON "sys_user"("deleted_at");

-- CreateIndex
CREATE INDEX "sys_user_role_role_id_idx" ON "sys_user_role"("role_id");

-- AddForeignKey
ALTER TABLE "sys_dept" ADD CONSTRAINT "sys_dept_leader_id_fkey" FOREIGN KEY ("leader_id") REFERENCES "sys_user"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_role_menu" ADD CONSTRAINT "sys_role_menu_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "sys_role"("role_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_role_menu" ADD CONSTRAINT "sys_role_menu_menu_id_fkey" FOREIGN KEY ("menu_id") REFERENCES "sys_menu"("menu_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_user_role" ADD CONSTRAINT "sys_user_role_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "sys_user"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_user_role" ADD CONSTRAINT "sys_user_role_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "sys_role"("role_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_user" ADD CONSTRAINT "sys_user_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "sys_post"("post_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_user" ADD CONSTRAINT "sys_user_dept_id_fkey" FOREIGN KEY ("dept_id") REFERENCES "sys_dept"("dept_id") ON DELETE SET NULL ON UPDATE CASCADE;

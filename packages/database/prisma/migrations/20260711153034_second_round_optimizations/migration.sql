/*
  Warnings:

  - You are about to drop the column `dept_id_set` on the `sys_role` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "sys_login_info" ALTER COLUMN "browser" SET DATA TYPE VARCHAR(200),
ALTER COLUMN "operation_system" SET DATA TYPE VARCHAR(200);

-- AlterTable
ALTER TABLE "sys_operation_log" ALTER COLUMN "request_url" SET DATA TYPE VARCHAR(512);

-- AlterTable
ALTER TABLE "sys_role" DROP COLUMN "dept_id_set";

-- AlterTable
ALTER TABLE "sys_user" ALTER COLUMN "sex" DROP DEFAULT;

-- CreateTable
CREATE TABLE "sys_role_dept" (
    "role_id" BIGINT NOT NULL,
    "dept_id" BIGINT NOT NULL,

    CONSTRAINT "sys_role_dept_pkey" PRIMARY KEY ("role_id","dept_id")
);

-- CreateIndex
CREATE INDEX "sys_role_dept_dept_id_idx" ON "sys_role_dept"("dept_id");

-- CreateIndex
CREATE INDEX "sys_user_username_status_idx" ON "sys_user"("username", "status");

-- AddForeignKey
ALTER TABLE "sys_role_dept" ADD CONSTRAINT "sys_role_dept_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "sys_role"("role_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sys_role_dept" ADD CONSTRAINT "sys_role_dept_dept_id_fkey" FOREIGN KEY ("dept_id") REFERENCES "sys_dept"("dept_id") ON DELETE RESTRICT ON UPDATE CASCADE;

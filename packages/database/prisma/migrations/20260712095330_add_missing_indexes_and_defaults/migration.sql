-- AlterTable
ALTER TABLE "sys_notice" ALTER COLUMN "create_time" SET DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "sys_operation_log" ALTER COLUMN "operation_time" SET DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE INDEX "sys_dept_status_idx" ON "sys_dept"("status");

-- CreateIndex
CREATE INDEX "sys_role_role_sort_idx" ON "sys_role"("role_sort");

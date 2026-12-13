-- 记录接口请求耗时，用于操作日志列表展示
ALTER TABLE "sys_operation_log" ADD COLUMN "cost_time" INTEGER NOT NULL DEFAULT 0;

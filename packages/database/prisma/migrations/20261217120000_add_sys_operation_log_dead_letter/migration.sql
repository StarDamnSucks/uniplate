-- 操作日志死信表：在线表写入重试耗尽后的兜底存储，避免审计记录静默丢失。
-- 日志类数据不参与软删除；只增不改，按运维策略清理。
-- payload 中的 BigInt 字段以字符串保存（JSON 不支持 BigInt），Date 为 ISO 字符串。

-- CreateTable
CREATE TABLE "sys_operation_log_dead_letter" (
    "dead_letter_id" BIGSERIAL NOT NULL,
    "payload" JSONB NOT NULL,
    "error" TEXT NOT NULL DEFAULT '',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "create_time" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sys_operation_log_dead_letter_pkey" PRIMARY KEY ("dead_letter_id")
);

-- CreateIndex
CREATE INDEX "sys_operation_log_dead_letter_time_idx" ON "sys_operation_log_dead_letter"("create_time" DESC);

-- 表与字段用途说明（供数据库运维与审计对账）
COMMENT ON TABLE "sys_operation_log_dead_letter" IS '操作日志死信（在线表写入重试耗尽后的兜底记录，供人工补录）';
COMMENT ON COLUMN "sys_operation_log_dead_letter"."payload" IS '原始日志 payload（BigInt 转字符串，Date 为 ISO 字符串）';
COMMENT ON COLUMN "sys_operation_log_dead_letter"."error" IS '最后一次写入在线表的错误信息（最多 4000 字符）';
COMMENT ON COLUMN "sys_operation_log_dead_letter"."attempts" IS '已尝试写入在线表的次数';
COMMENT ON COLUMN "sys_operation_log_dead_letter"."create_time" IS '进入死信表的时间';

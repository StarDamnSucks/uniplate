-- #361：操作日志投递是 at-least-once（写库成功但客户端等待结果超时/断连会重试，
-- spool 确认失败也会在重启后重放），在线表与死信表都没有幂等键，可能产生重复行。
--
-- delivery_key 在日志构建时生成一次，重试与重放复用同一个值；唯一索引配合
-- 写入方的 ON CONFLICT DO NOTHING（Prisma createMany skipDuplicates），
-- 让重复投递变成 no-op。
--
-- 列可空：升级前的历史行没有幂等键（PostgreSQL 的唯一索引允许多个 NULL），
-- 新写入的行一律带值。
--
-- sys_operation_log 属于 LARGE_TABLES：唯一索引必须先按「大表索引」流程在
-- 事务外并发预建（登记于 packages/database/scripts/lib/prebuild-indexes.mjs，
-- 统一 migrate 入口会自动执行）：
--   CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS ...
-- 预建后本迁移中的 IF NOT EXISTS 为 no-op；空库/小库则直接建索引。
ALTER TABLE "sys_operation_log" ADD COLUMN IF NOT EXISTS "delivery_key" VARCHAR(64);

ALTER TABLE "sys_operation_log_dead_letter" ADD COLUMN "delivery_key" VARCHAR(64);

-- 归档表与在线表保持列一致（check-db-catalog 的 columns = archive 契约）
ALTER TABLE "sys_operation_log_archive" ADD COLUMN "delivery_key" VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS "sys_operation_log_delivery_key_key"
  ON "sys_operation_log"("delivery_key");

CREATE UNIQUE INDEX "sys_operation_log_dead_letter_delivery_key_key"
  ON "sys_operation_log_dead_letter"("delivery_key");

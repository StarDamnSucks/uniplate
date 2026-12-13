-- 用户列表按邮箱模糊搜索（ILIKE '%kw%'）缺少 pg_trgm 索引，数据量上来后会退化为全表扫描。
-- 与 username/nickname 的 trigram 索引保持一致；email 是 varchar，无需表达式索引。
--
-- sys_user 属于 LARGE_TABLES：生产/大库必须先按 scripts/check-migration-safety.mjs
-- 的「大表索引」流程在事务外执行
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_user_email_trgm_idx"
--     ON "sys_user" USING gin ("email" gin_trgm_ops);
-- 预建索引后本迁移中的 IF NOT EXISTS 为 no-op；空库/小库则直接建索引。
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "sys_user_email_trgm_idx"
  ON "sys_user" USING gin ("email" gin_trgm_ops);

-- 用户/角色列表的模糊搜索（ILIKE '%kw%'）缺少 pg_trgm 索引，
-- 数据量上来后会退化为全表扫描。日志表已有同类索引，这里补齐。
-- citext 列不能直接建 gin_trgm_ops，需要先转 text 的表达式索引。
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "sys_user_username_trgm_idx"
  ON "sys_user" USING gin ((username::text) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "sys_user_nickname_trgm_idx"
  ON "sys_user" USING gin ("nickname" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "sys_role_role_name_trgm_idx"
  ON "sys_role" USING gin ("role_name" gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "sys_role_role_key_trgm_idx"
  ON "sys_role" USING gin ((role_key::text) gin_trgm_ops);

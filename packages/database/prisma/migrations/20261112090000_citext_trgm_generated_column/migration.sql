-- citext 列的 ILIKE 用不到 ((col)::text) 表达式索引：
-- 查询走 citext 运算符比较（不产生 ::text 转换），规划器无法把
-- `username ILIKE $1` 匹配到 `gin (((username)::text) gin_trgm_ops)`。
-- 实测（enable_seqscan=off）仍是 Seq Scan；直接对 citext 建
-- `gin (username gin_trgm_ops)` 同样不命中。
--
-- 解决方式：为这两列各加一个 STORED 生成列（值即 (col)::text），
-- 把 trgm 索引建在生成列上，应用层模糊查询改为查生成列。
-- 优点：不改列类型（citext 的大小写不敏感唯一性/比较语义保持不变），
-- 查询也不需要 $queryRaw 手写 ::text 转换。
ALTER TABLE "sys_user"
  ADD COLUMN "username_search" text
  GENERATED ALWAYS AS ((username)::text) STORED NOT NULL;

DROP INDEX IF EXISTS "sys_user_username_trgm_idx";

CREATE INDEX "sys_user_username_trgm_idx"
  ON "sys_user" USING gin ("username_search" gin_trgm_ops);

ALTER TABLE "sys_role"
  ADD COLUMN "role_key_search" text
  GENERATED ALWAYS AS ((role_key)::text) STORED NOT NULL;

DROP INDEX IF EXISTS "sys_role_role_key_trgm_idx";

CREATE INDEX "sys_role_role_key_trgm_idx"
  ON "sys_role" USING gin ("role_key_search" gin_trgm_ops);

COMMENT ON COLUMN "sys_user"."username_search" IS
  'username 的 text 投影，仅供 pg_trgm 模糊搜索（应用层查询用户列表时使用）';
COMMENT ON COLUMN "sys_role"."role_key_search" IS
  'role_key 的 text 投影，仅供 pg_trgm 模糊搜索（应用层查询角色列表时使用）';

-- #412：登录日志增加可关联的用户标识，数据权限不再按部门全员用户名拼 IN 列表。
--
-- 1. sys_login_info / sys_login_info_archive 增加可空 user_id；未知用户名或
--    迁移前尚未回填的历史行允许为空，回填见下一条迁移。
-- 2. 数据库触发器在写入时按用户名补齐 user_id（仅当调用方未提供时），
--    保证旧代码、直接 Prisma 写入与历史重放都能得到一致关联。
-- 3. 外键先 NOT VALID 添加，避免迁移事务内扫描大表；回填迁移末尾再 VALIDATE。
-- 4. 复合索引由 packages/database/scripts/prebuild-large-table-indexes.mjs 在
--    事务外 CONCURRENTLY 预建（sys_login_info 属于 LARGE_TABLES），这里
--    IF NOT EXISTS 为 no-op；空库/测试镜像则直接创建。
ALTER TABLE "sys_login_info" ADD COLUMN IF NOT EXISTS "user_id" BIGINT;
ALTER TABLE "sys_login_info_archive" ADD COLUMN IF NOT EXISTS "user_id" BIGINT;

CREATE OR REPLACE FUNCTION "sys_login_info_fill_user_id"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- 调用方已提供 user_id 时不重复查用户；未知用户名保持 NULL。
  IF NEW."user_id" IS NULL AND NEW."username" <> '' THEN
    SELECT u."user_id"
      INTO NEW."user_id"
      FROM "sys_user" u
     WHERE u."username" = NEW."username"::citext
       AND u."deleted_at" IS NULL
     LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "sys_login_info_fill_user_id_trg" ON "sys_login_info";
CREATE TRIGGER "sys_login_info_fill_user_id_trg"
  BEFORE INSERT ON "sys_login_info"
  FOR EACH ROW
  EXECUTE FUNCTION "sys_login_info_fill_user_id"();

ALTER TABLE "sys_login_info"
  ADD CONSTRAINT "sys_login_info_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "sys_user"("user_id")
  ON DELETE SET NULL ON UPDATE CASCADE
  NOT VALID;

CREATE INDEX IF NOT EXISTS "sys_login_info_user_time_id_idx"
  ON "sys_login_info" ("user_id", "login_time" DESC, "info_id" DESC);

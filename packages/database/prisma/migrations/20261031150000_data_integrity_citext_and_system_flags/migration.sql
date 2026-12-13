-- 大小写不敏感唯一：username / role_key / config_key
CREATE EXTENSION IF NOT EXISTS citext;

ALTER TABLE "sys_user"
  ALTER COLUMN "username" TYPE citext USING "username"::citext;

ALTER TABLE "sys_role"
  ALTER COLUMN "role_key" TYPE citext USING "role_key"::citext;

ALTER TABLE "sys_config"
  ALTER COLUMN "config_key" TYPE citext USING "config_key"::citext;

-- 内置角色显式标记
ALTER TABLE "sys_role"
  ADD COLUMN "is_system" BOOLEAN NOT NULL DEFAULT false;

UPDATE "sys_role"
SET "is_system" = true
WHERE "role_id" = 1 OR lower("role_key"::text) = 'admin';

-- 核心标识/名称禁止空白串
ALTER TABLE "sys_user"
  ADD CONSTRAINT "sys_user_username_not_blank_check"
  CHECK (char_length(btrim("username")) BETWEEN 1 AND 64) NOT VALID;
ALTER TABLE "sys_user"
  VALIDATE CONSTRAINT "sys_user_username_not_blank_check";

ALTER TABLE "sys_user"
  ADD CONSTRAINT "sys_user_nickname_not_blank_check"
  CHECK (char_length(btrim("nickname")) BETWEEN 1 AND 32) NOT VALID;
ALTER TABLE "sys_user"
  VALIDATE CONSTRAINT "sys_user_nickname_not_blank_check";

ALTER TABLE "sys_role"
  ADD CONSTRAINT "sys_role_role_key_not_blank_check"
  CHECK (char_length(btrim("role_key")) BETWEEN 1 AND 128) NOT VALID;
ALTER TABLE "sys_role"
  VALIDATE CONSTRAINT "sys_role_role_key_not_blank_check";

ALTER TABLE "sys_role"
  ADD CONSTRAINT "sys_role_role_name_not_blank_check"
  CHECK (char_length(btrim("role_name")) BETWEEN 1 AND 32) NOT VALID;
ALTER TABLE "sys_role"
  VALIDATE CONSTRAINT "sys_role_role_name_not_blank_check";

ALTER TABLE "sys_config"
  ADD CONSTRAINT "sys_config_config_key_not_blank_check"
  CHECK (char_length(btrim("config_key")) BETWEEN 1 AND 128) NOT VALID;
ALTER TABLE "sys_config"
  VALIDATE CONSTRAINT "sys_config_config_key_not_blank_check";

ALTER TABLE "sys_dept"
  ADD CONSTRAINT "sys_dept_dept_name_not_blank_check"
  CHECK (char_length(btrim("dept_name")) BETWEEN 1 AND 64) NOT VALID;
ALTER TABLE "sys_dept"
  VALIDATE CONSTRAINT "sys_dept_dept_name_not_blank_check";

ALTER TABLE "sys_menu"
  ADD CONSTRAINT "sys_menu_menu_name_not_blank_check"
  CHECK (char_length(btrim("menu_name")) BETWEEN 1 AND 64) NOT VALID;
ALTER TABLE "sys_menu"
  VALIDATE CONSTRAINT "sys_menu_menu_name_not_blank_check";

ALTER TABLE "sys_notice"
  ADD CONSTRAINT "sys_notice_notice_title_not_blank_check"
  CHECK (char_length(btrim("notice_title")) BETWEEN 1 AND 64) NOT VALID;
ALTER TABLE "sys_notice"
  VALIDATE CONSTRAINT "sys_notice_notice_title_not_blank_check";

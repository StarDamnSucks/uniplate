-- #412：回填登录日志的 user_id 并验证外键。
--
-- 单独放在第二条迁移中：上一条迁移的 ADD COLUMN 需要短时 ACCESS EXCLUSIVE
-- 锁，Prisma 把单条迁移包在事务里，放在同一事务内做大表 UPDATE 会一直阻塞
-- 读写。本迁移不再持有表级 DDL 锁，UPDATE 只持行锁，可在在线期间完成；
-- 同时覆盖在线表与归档表，历史数据与归档副本保持同构。
UPDATE "sys_login_info" l
   SET "user_id" = u."user_id"
  FROM "sys_user" u
 WHERE l."user_id" IS NULL
   AND l."username" <> ''
   AND u."deleted_at" IS NULL
   AND u."username" = l."username"::citext;

UPDATE "sys_login_info_archive" l
   SET "user_id" = u."user_id"
  FROM "sys_user" u
 WHERE l."user_id" IS NULL
   AND l."username" <> ''
   AND u."deleted_at" IS NULL
   AND u."username" = l."username"::citext;

ALTER TABLE "sys_login_info"
  VALIDATE CONSTRAINT "sys_login_info_user_id_fkey";

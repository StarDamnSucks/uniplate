-- 新角色默认最小权限（仅本人），避免未显式选择时获得全部数据权限
ALTER TABLE "sys_role" ALTER COLUMN "data_scope" SET DEFAULT 5;

-- 选项/元信息可能超过原 1024 限制，改为 Text
ALTER TABLE "sys_config" ALTER COLUMN "config_options" TYPE TEXT;
ALTER TABLE "sys_menu" ALTER COLUMN "meta_info" TYPE TEXT;

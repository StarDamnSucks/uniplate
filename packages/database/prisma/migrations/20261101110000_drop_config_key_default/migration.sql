-- config_key 为空串时无法通过非空白 check 约束，移除默认值避免静默写入空键
ALTER TABLE "sys_config" ALTER COLUMN "config_key" DROP DEFAULT;

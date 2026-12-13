-- 敏感配置加密后长度可能超过 VarChar(256)，改为 Text
ALTER TABLE "sys_config" ALTER COLUMN "configValue" TYPE TEXT;

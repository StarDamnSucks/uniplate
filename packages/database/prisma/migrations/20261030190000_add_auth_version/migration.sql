-- 认证版本：改密/停用时递增，使已签发的 Access Token 立即失效
ALTER TABLE "sys_user"
  ADD COLUMN "auth_version" INTEGER NOT NULL DEFAULT 0;

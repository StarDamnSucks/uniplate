-- 首次登录强制修改密码标记
ALTER TABLE "sys_user" ADD COLUMN "must_change_password" BOOLEAN NOT NULL DEFAULT false;

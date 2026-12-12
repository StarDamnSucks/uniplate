-- 移除参数设置与通知公告模块
-- 1) 清理角色-菜单关联与菜单/按钮权限
-- 2) 删除两张业务表（索引、序列、CHECK 约束随表删除）

DELETE FROM "sys_role_menu"
WHERE "menu_id" IN (
  SELECT "menu_id" FROM "sys_menu"
  WHERE "path" IN ('/system/configs', '/system/notices')
     OR "permission" LIKE 'system:config:%'
     OR "permission" LIKE 'system:notice:%'
);

DELETE FROM "sys_menu"
WHERE "path" IN ('/system/configs', '/system/notices')
   OR "permission" LIKE 'system:config:%'
   OR "permission" LIKE 'system:notice:%';

DROP TABLE IF EXISTS "sys_config";
DROP TABLE IF EXISTS "sys_notice";

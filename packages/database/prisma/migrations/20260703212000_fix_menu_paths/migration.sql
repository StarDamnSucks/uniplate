-- 注意：本迁移按种子基线 menu_id 硬编码，仅适用于标准种子库。
-- 从旧版本升级、曾人工调整菜单的库请按 path/permission 校验，
-- 不要依赖固定主键，必要时手工执行等价 UPDATE。
-- Fix menu paths to match frontend route structure
-- System management
UPDATE sys_menu SET path = '/system/users' WHERE menu_id = 5;
UPDATE sys_menu SET path = '/system/roles' WHERE menu_id = 6;
UPDATE sys_menu SET path = '/system/menus' WHERE menu_id = 7;
UPDATE sys_menu SET path = '/system/depts' WHERE menu_id = 8;
UPDATE sys_menu SET path = '/system/posts' WHERE menu_id = 9;
UPDATE sys_menu SET path = '/system/configs' WHERE menu_id = 10;
UPDATE sys_menu SET path = '/system/notices' WHERE menu_id = 11;
UPDATE sys_menu SET path = '/system/logs' WHERE menu_id = 12;
UPDATE sys_menu SET path = '/system/logs/operation' WHERE menu_id = 18;
UPDATE sys_menu SET path = '/system/logs/login' WHERE menu_id = 19;
-- System monitor
UPDATE sys_menu SET path = '/monitor/online' WHERE menu_id = 13;
UPDATE sys_menu SET path = '/monitor/druid' WHERE menu_id = 14;
UPDATE sys_menu SET path = '/monitor/server' WHERE menu_id = 15;
UPDATE sys_menu SET path = '/monitor/cache' WHERE menu_id = 16;
-- System tools
UPDATE sys_menu SET path = '/tool/swagger' WHERE menu_id = 17;

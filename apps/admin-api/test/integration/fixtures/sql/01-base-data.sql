-- 基础测试数据
-- 用于集成测试的初始数据

-- 基础部门
INSERT INTO sys_dept (dept_id, parent_id, ancestors, dept_name, order_num, status, leader_name)
VALUES 
  (100, 0, '0', '测试总公司', 1, 1, '管理员'),
  (101, 100, '0,100', '技术部', 1, 1, NULL),
  (102, 100, '0,100', '市场部', 2, 1, NULL),
  (103, 101, '0,100,101', '前端组', 1, 1, NULL),
  (104, 101, '0,100,101', '后端组', 2, 1, NULL);

-- 基础菜单
INSERT INTO sys_menu (menu_id, menu_name, menu_type, order_num, router_name, parent_id, path, permission, meta_info, status)
VALUES 
  (100, '系统管理', 0, 1, '', 0, '/system', NULL, '{"icon":"ep:management"}', 1),
  (101, '用户管理', 1, 1, 'SystemUsers', 100, '/system/users', 'system:user:list', '{"icon":"ep:user-filled"}', 1),
  (102, '角色管理', 1, 2, 'SystemRoles', 100, '/system/roles', 'system:role:list', '{"icon":"ep:user"}', 1),
  (103, '菜单管理', 1, 3, 'SystemMenus', 100, '/system/menus', 'system:menu:list', '{"icon":"ep:menu"}', 1),
  (104, '部门管理', 1, 4, 'SystemDepts', 100, '/system/depts', 'system:dept:list', '{"icon":"fa-solid:code-branch"}', 1),
  (108, '日志管理', 0, 2, '', 0, '/logs', NULL, '{"icon":"ep:document"}', 1),
  (109, '操作日志', 1, 1, 'OperationLogs', 108, '/system/logs/operation', 'monitor:operlog:list', '{"icon":"ep:document"}', 1),
  (110, '登录日志', 1, 2, 'LoginLogs', 108, '/system/logs/login', 'monitor:logininfor:list', '{"icon":"ep:document"}', 1);

-- 基础角色
INSERT INTO sys_role (role_id, role_name, role_key, role_sort, data_scope, status)
VALUES 
  (100, '超级管理员', 'admin', 1, 1, 1),
  (101, '普通用户', 'user', 2, 5, 1),
  (102, '测试角色', 'test', 3, 2, 1);

-- 超级管理员拥有所有菜单权限
INSERT INTO sys_role_menu (role_id, menu_id)
SELECT 100, menu_id FROM sys_menu WHERE menu_id IN (100, 101, 102, 103, 104, 108, 109, 110);

-- 普通用户只有查看权限
INSERT INTO sys_role_menu (role_id, menu_id)
VALUES (101, 101), (101, 102), (101, 104);

-- 测试角色有用户和角色管理权限
INSERT INTO sys_role_menu (role_id, menu_id)
VALUES (102, 101), (102, 102);

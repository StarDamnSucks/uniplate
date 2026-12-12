-- 测试操作日志数据

INSERT INTO sys_operation_log (
  operation_id, business_type, request_method, request_module, request_url,
  called_method, operator_type, user_id, username, operator_ip,
  operator_location, dept_id, dept_name, status, operation_time
)
VALUES 
  (1001, 1, 1, '用户管理', '/sys-users', 'SysUserController.create', 1, 1004, 'test_admin', '127.0.0.1', '本地', 100, '测试总公司', 1, NOW() - INTERVAL '2 hours'),
  (1002, 2, 2, '用户管理', '/sys-users/1001', 'SysUserController.update', 1, 1004, 'test_admin', '127.0.0.1', '本地', 100, '测试总公司', 1, NOW() - INTERVAL '1 hour'),
  (1003, 3, 3, '角色管理', '/sys-roles/999', 'SysRoleController.delete', 1, 1004, 'test_admin', '127.0.0.1', '本地', 100, '测试总公司', 1, NOW() - INTERVAL '30 minutes'),
  (1004, 10, 1, '认证', '/auth/login', 'AuthController.login', 1, 1001, 'test_user1', '127.0.0.1', '本地', 101, '技术部', 1, NOW() - INTERVAL '15 minutes'),
  (1005, 2, 2, '部门管理', '/sys-depts/101', 'SysDeptController.update', 1, 1004, 'test_admin', '127.0.0.1', '本地', 100, '测试总公司', 0, NOW() - INTERVAL '5 minutes');

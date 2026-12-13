-- 测试登录日志数据

INSERT INTO sys_login_info (
  info_id, username, ip_address, login_location, browser, operation_system,
  status, msg, login_time
)
VALUES 
  (1001, 'test_admin', '127.0.0.1', '本地', 'Chrome 120', 'macOS', 1, '登录成功', NOW() - INTERVAL '3 hours'),
  (1002, 'test_user1', '127.0.0.1', '本地', 'Chrome 120', 'macOS', 1, '登录成功', NOW() - INTERVAL '2 hours'),
  (1003, 'test_user1', '192.168.1.100', '内网', 'Firefox 121', 'Windows', 1, '登录成功', NOW() - INTERVAL '1 hour'),
  (1004, 'invalid_user', '10.0.0.1', '未知', 'Chrome 120', 'Linux', 0, '用户不存在', NOW() - INTERVAL '30 minutes'),
  (1005, 'test_user2', '127.0.0.1', '本地', 'Safari 17', 'macOS', 0, '密码错误', NOW() - INTERVAL '15 minutes'),
  (1006, 'test_admin', '127.0.0.1', '本地', 'Chrome 120', 'macOS', 1, '登录成功', NOW() - INTERVAL '5 minutes');

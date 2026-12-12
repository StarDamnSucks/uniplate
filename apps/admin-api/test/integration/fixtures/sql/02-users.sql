-- 测试用户数据
-- 密码为 'admin123' 的 bcrypt hash

-- 测试用户（普通用户）
INSERT INTO sys_user (user_id, username, nickname, password, status, dept_id, is_admin)
VALUES 
  (1001, 'test_user1', '测试用户1', '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy', 1, 101, false),
  (1002, 'test_user2', '测试用户2', '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy', 1, 102, false),
  (1003, 'test_user3', '测试用户3', '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy', 0, 103, false);  -- 停用用户

-- 测试管理员
INSERT INTO sys_user (user_id, username, nickname, password, status, dept_id, is_admin)
VALUES 
  (1004, 'test_admin', '测试管理员', '$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy', 1, 100, true);

-- 用户角色关联
INSERT INTO sys_user_role (user_id, role_id)
VALUES 
  (1001, 101),  -- test_user1 -> 普通用户
  (1002, 101),  -- test_user2 -> 普通用户
  (1003, 101),  -- test_user3 -> 普通用户
  (1004, 100);  -- test_admin -> 超级管理员

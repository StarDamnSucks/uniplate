-- 登录/刷新属于认证事件，已记录在 sys_login_info（登录日志）中。
-- 操作日志仅保留业务操作，清理历史重复的认证记录，避免列表被登录事件淹没。
DELETE FROM "sys_operation_log"
WHERE "request_url" IN ('/auth/login', '/auth/refresh');

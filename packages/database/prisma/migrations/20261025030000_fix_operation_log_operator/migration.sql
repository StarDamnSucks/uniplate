-- 登录接口为 @Public，历史操作日志没有 request.user，导致操作人为空。
-- 从已脱敏的请求参数中回填登录用户名。
UPDATE "sys_operation_log"
SET "username" = LEFT(
  substring("operation_param" from '"username"\s*:\s*"([^"]*)"'),
  32
)
WHERE "request_url" = '/auth/login'
  AND ("username" IS NULL OR "username" = '')
  AND "operation_param" ~ '"username"\s*:\s*"';

-- 刷新令牌是自动会话行为，不属于业务操作；清理历史空操作人的刷新日志。
DELETE FROM "sys_operation_log"
WHERE "request_url" = '/auth/refresh'
  AND ("username" IS NULL OR "username" = '');

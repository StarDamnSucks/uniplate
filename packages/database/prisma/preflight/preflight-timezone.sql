-- ============================================================================
-- 时间戳迁移时区预检（只读，可重复执行）
--
-- 适用迁移：
--   20261030160000_timestamps_and_log_indexes
--     ALTER COLUMN ... TYPE timestamptz(3) USING col AT TIME ZONE 'UTC'
--
-- 背景：
--   `AT TIME ZONE 'UTC'` 假设旧 `timestamp` 列里存的是 UTC 墙钟。若历史数据
--   实际是按本地时区写入（例如旧脚本用 now()::timestamp、或非 Prisma 工具导入），
--   迁移会把它们整体偏移一个时区差，之后的时间筛选、日志保留、分页排序都会错。
--
-- 用法（必须在执行上述迁移之前）：
--   psql "$DATABASE_URL" -f packages/database/prisma/preflight/preflight-timezone.sql
--
-- 说明：
--   1. 本脚本只执行 SELECT，不修改数据。
--   2. 第 2 节期望 0 行：出现“未来时间”说明旧值不是 UTC，迁移前必须先确认
--      数据来源并订正，否则迁移后无法自动还原。
-- ============================================================================


-- ============================================================================
-- 1. 会话与服务端时区（仅提示）
--
-- 迁移使用 AT TIME ZONE 'UTC' 显式解释旧值，因此会话时区不影响迁移本身；
-- 但应用写入 `timestamp` 列时的行为与它有关，排查偏移时需要记录。
-- ============================================================================

SHOW timezone;

SELECT current_setting('TimeZone') AS session_timezone,
       (now()::timestamp - (now() AT TIME ZONE 'UTC')) AS local_minus_utc;


-- ============================================================================
-- 2. 未来时间戳（期望 0 行）
--
-- 正常数据不可能出现在未来。若某列出现未来时间，说明旧值是按本地时区写入的，
-- 迁移按 UTC 解释后会整体前移（东八区约 +8h），必须先人工订正。
-- 这里用 now()::timestamp + 10 分钟留出时钟偏差余量。
-- ============================================================================

SELECT 'sys_user.login_date' AS column_name, count(*) AS future_rows
FROM sys_user
WHERE login_date > now()::timestamp + interval '10 minutes'
UNION ALL
SELECT 'sys_user.create_time', count(*)
FROM sys_user
WHERE create_time > now()::timestamp + interval '10 minutes'
UNION ALL
SELECT 'sys_role.create_time', count(*)
FROM sys_role
WHERE create_time > now()::timestamp + interval '10 minutes'
UNION ALL
SELECT 'sys_dept.create_time', count(*)
FROM sys_dept
WHERE create_time > now()::timestamp + interval '10 minutes'
UNION ALL
SELECT 'sys_menu.create_time', count(*)
FROM sys_menu
WHERE create_time > now()::timestamp + interval '10 minutes'
UNION ALL
SELECT 'sys_operation_log.operation_time', count(*)
FROM sys_operation_log
WHERE operation_time > now()::timestamp + interval '10 minutes'
UNION ALL
SELECT 'sys_login_info.login_time', count(*)
FROM sys_login_info
WHERE login_time > now()::timestamp + interval '10 minutes';

-- 之后每一行都应为 0；非 0 时停止迁移并核对数据来源。

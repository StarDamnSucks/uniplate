-- ============================================================================
-- 迁移升级前置数据体检（只读，可重复执行）
--
-- 适用迁移：
--   20261031150000_data_integrity_citext_and_system_flags（citext / 空白串）
--   20261030150000_normalize_columns_and_constraints（枚举与范围类 CHECK）
--   20261030160000_timestamps_and_log_indexes（大表重写）
--   20261112090000_citext_trgm_generated_column（生成列整表回填）
--
-- 用法：
--   psql "$DATABASE_URL" -f packages/database/prisma/preflight/preflight-data-integrity.sql
--
-- 说明：
--   1. 本脚本只执行 SELECT，不会修改任何数据。
--   2. 第 1、2 节期望 0 行，出现非 0 行时请先人工修复再执行迁移；
--      第 3 节为扩展可用性与权限检查，第 4 节为表体积/行数评估，
--      均按各查询的注释与输出列判断结果。
--   3. 唯一键重复检测仅覆盖未软删除记录，与迁移后的部分唯一索引保持一致；
--      非空/长度检测覆盖全部记录（含软删除行），因为 CHECK 约束对全表生效。
--   4. 第 2.2 节的枚举/范围约束**没有**用 NOT VALID，`ADD CONSTRAINT` 会即刻
--      全表校验，脏数据会让整条迁移回滚；升级前必须先清理到 0 行。
--   5. 第 4 节的 `needs_maintenance_window = true` 表示当前数据量下
--      `ALTER COLUMN TYPE` / 生成列回填会长时间持有 ACCESS EXCLUSIVE 锁，
--      必须停机窗口执行；判定阈值见该节的 `THRESHOLDS` 注释。
-- ============================================================================


-- ============================================================================
-- 1. citext 大小写不敏感唯一键预检
--
-- 迁移会将 username / role_key / config_key 转为 citext，并保留
-- “仅未删除记录”的部分唯一索引。若仅大小写不同的记录已存在，
-- ALTER COLUMN 重建索引时会失败。
--
-- 期望 0 行。
-- ============================================================================

-- 1.1 sys_user.username（忽略大小写后的重复用户名）
SELECT
  lower(username::text) AS normalized_username,
  count(*) AS duplicate_count,
  array_agg(user_id ORDER BY user_id) AS user_ids
FROM sys_user
WHERE deleted_at IS NULL
GROUP BY lower(username::text)
HAVING count(*) > 1;

-- 1.2 sys_role.role_key（忽略大小写后的重复角色标识）
SELECT
  lower(role_key::text) AS normalized_role_key,
  count(*) AS duplicate_count,
  array_agg(role_id ORDER BY role_id) AS role_ids
FROM sys_role
WHERE deleted_at IS NULL
GROUP BY lower(role_key::text)
HAVING count(*) > 1;

-- ============================================================================
-- 2. CHECK 约束数据预检（空白串 / 超长）
--
-- 迁移会为以下 6 个字段添加
--   CHECK (char_length(btrim(col)) BETWEEN 1 AND max_len)
-- 且会对全表执行 VALIDATE CONSTRAINT。
-- 因此这里故意不附加 deleted_at 过滤，软删除行同样会阻塞迁移。
--
-- 期望 0 行。
-- ============================================================================

SELECT 'sys_user.username' AS column_name,
       user_id::text AS row_id,
       username::text AS raw_value,
       char_length(btrim(username::text)) AS trimmed_length,
       CASE WHEN char_length(btrim(username::text)) = 0 THEN '空白' ELSE '超长' END AS issue
FROM sys_user
WHERE char_length(btrim(username::text)) NOT BETWEEN 1 AND 64

UNION ALL

SELECT 'sys_user.nickname',
       user_id::text,
       nickname::text,
       char_length(btrim(nickname::text)),
       CASE WHEN char_length(btrim(nickname::text)) = 0 THEN '空白' ELSE '超长' END
FROM sys_user
WHERE char_length(btrim(nickname::text)) NOT BETWEEN 1 AND 32

UNION ALL

SELECT 'sys_role.role_key',
       role_id::text,
       role_key::text,
       char_length(btrim(role_key::text)),
       CASE WHEN char_length(btrim(role_key::text)) = 0 THEN '空白' ELSE '超长' END
FROM sys_role
WHERE char_length(btrim(role_key::text)) NOT BETWEEN 1 AND 128

UNION ALL

SELECT 'sys_role.role_name',
       role_id::text,
       role_name::text,
       char_length(btrim(role_name::text)),
       CASE WHEN char_length(btrim(role_name::text)) = 0 THEN '空白' ELSE '超长' END
FROM sys_role
WHERE char_length(btrim(role_name::text)) NOT BETWEEN 1 AND 32

UNION ALL

SELECT 'sys_dept.dept_name',
       dept_id::text,
       dept_name::text,
       char_length(btrim(dept_name::text)),
       CASE WHEN char_length(btrim(dept_name::text)) = 0 THEN '空白' ELSE '超长' END
FROM sys_dept
WHERE char_length(btrim(dept_name::text)) NOT BETWEEN 1 AND 64

UNION ALL

SELECT 'sys_menu.menu_name',
       menu_id::text,
       menu_name::text,
       char_length(btrim(menu_name::text)),
       CASE WHEN char_length(btrim(menu_name::text)) = 0 THEN '空白' ELSE '超长' END
FROM sys_menu
WHERE char_length(btrim(menu_name::text)) NOT BETWEEN 1 AND 64;


-- ============================================================================
-- 2.1 sys_menu.permission 重复检测
--
-- 迁移会创建 sys_menu_permission_active_key 部分唯一索引；
-- 未删除菜单中存在重复权限标识会阻塞迁移。期望 0 行。
-- ============================================================================

SELECT permission,
       count(*) AS duplicate_count,
       array_agg(menu_id ORDER BY menu_id) AS menu_ids
FROM sys_menu
WHERE deleted_at IS NULL
  AND permission IS NOT NULL
  AND permission <> ''
GROUP BY permission
HAVING count(*) > 1;


-- ============================================================================
-- 2.2 枚举 / 范围类 CHECK 预检（适用 20261030150000）
--
-- 迁移中的这些约束**不是** NOT VALID，`ADD CONSTRAINT` 会立刻校验全表；
-- 存在越界值时整条迁移回滚。与第 2 节一样，这里不附加 deleted_at 过滤，
-- 软删除行同样会阻塞迁移。每节期望 0 行。
-- ============================================================================

-- 2.2.1 sys_dept.status 必须是 0/1
SELECT 'sys_dept.status' AS constraint_name, dept_id::text AS row_id,
       status::text AS raw_value
FROM sys_dept
WHERE status NOT IN (0, 1)

UNION ALL

-- 2.2.2 sys_dept.parent_id / order_num 非负
SELECT 'sys_dept.parent_id', dept_id::text, parent_id::text FROM sys_dept WHERE parent_id < 0
UNION ALL
SELECT 'sys_dept.order_num', dept_id::text, order_num::text FROM sys_dept WHERE order_num < 0

UNION ALL

-- 2.2.3 sys_menu.status / menu_type / parent_id / order_num
SELECT 'sys_menu.status', menu_id::text, status::text FROM sys_menu WHERE status NOT IN (0, 1)
UNION ALL
SELECT 'sys_menu.menu_type', menu_id::text, menu_type::text FROM sys_menu WHERE menu_type NOT IN (0, 1, 2)
UNION ALL
SELECT 'sys_menu.parent_id', menu_id::text, parent_id::text FROM sys_menu WHERE parent_id < 0
UNION ALL
SELECT 'sys_menu.order_num', menu_id::text, order_num::text FROM sys_menu WHERE order_num < 0

UNION ALL

-- 2.2.4 sys_role.status / data_scope（1-5）/ role_sort
SELECT 'sys_role.status', role_id::text, status::text FROM sys_role WHERE status NOT IN (0, 1)
UNION ALL
SELECT 'sys_role.data_scope', role_id::text, data_scope::text
FROM sys_role
WHERE data_scope NOT BETWEEN 1 AND 5
UNION ALL
SELECT 'sys_role.role_sort', role_id::text, role_sort::text FROM sys_role WHERE role_sort < 0

UNION ALL

-- 2.2.5 sys_user.status
SELECT 'sys_user.status', user_id::text, status::text FROM sys_user WHERE status NOT IN (0, 1)

UNION ALL

-- 2.2.6 日志表枚举 / 非负（sys_operation_log 的 request_method 允许 0-4）
SELECT 'sys_operation_log.status', operation_id::text, status::text
FROM sys_operation_log
WHERE status NOT IN (0, 1)
UNION ALL
SELECT 'sys_operation_log.business_type', operation_id::text, business_type::text
FROM sys_operation_log
WHERE business_type < 0
UNION ALL
SELECT 'sys_operation_log.request_method', operation_id::text, request_method::text
FROM sys_operation_log
WHERE request_method NOT BETWEEN 0 AND 4
UNION ALL
SELECT 'sys_operation_log.cost_time', operation_id::text, cost_time::text
FROM sys_operation_log
WHERE cost_time < 0

UNION ALL

-- 2.2.7 sys_login_info.status
SELECT 'sys_login_info.status', info_id::text, status::text
FROM sys_login_info
WHERE status NOT IN (0, 1);


-- ============================================================================
-- 3. citext 扩展可用性与安装权限检查
--
-- 迁移脚本会执行 CREATE EXTENSION IF NOT EXISTS citext。
-- PostgreSQL 13+ 中 citext 为 trusted extension：
--   - 超级用户可直接安装；
--   - 普通用户需要数据库的 CREATE 权限（通常是数据库属主）。
-- 若下列检查不满足，请先由 DBA 手动安装 citext 再执行迁移。
-- ============================================================================

-- 3.1 扩展是否已安装（期望 1 行；0 行表示尚未安装，但服务端需先提供该扩展）
SELECT extname, extversion
FROM pg_extension
WHERE extname = 'citext';

-- 3.2 服务端是否提供 citext 扩展（期望 1 行；0 行表示需要安装 postgresql-contrib）
SELECT name, default_version, installed_version
FROM pg_available_extensions
WHERE name = 'citext';

-- 3.3 当前用户是否具备安装扩展的权限
-- 期望：is_superuser = true 或 can_create_in_database = true。
SELECT current_user AS db_user,
       current_database() AS db_name,
       (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS is_superuser,
       has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_in_database;


-- ============================================================================
-- 4. 大表迁移体量评估（是否需要维护窗口）
--
-- 本节量化上一轮 P3-25 遗留的风险：以下迁移在 Prisma 事务内执行，无法使用
-- CONCURRENTLY / NOT VALID，数据量大时会长时间持有 ACCESS EXCLUSIVE 锁：
--   20261030160000_timestamps_and_log_indexes
--      日志表 ALTER COLUMN TYPE timestamptz(3) + SET NOT NULL + 非并发建索引
--   20261112090000_citext_trgm_generated_column
--      sys_user / sys_role ADD COLUMN ... GENERATED ... STORED 整表回填
--
-- THRESHOLDS（超过任一阈值即输出 needs_maintenance_window）：
--   日志表（sys_operation_log* / sys_login_info*）  500 万行  或  5 GB / 2 GB
--   业务表（sys_user / sys_role）                  20 万行  或  1 GB
-- 阈值是「停机窗口」的下限经验值，不是绝对安全线；接近阈值时也应选择低峰执行。
--
-- 行数来自 pg_class.reltuples（统计估算），从未 ANALYZE 的表返回 -1 → 'unknown'，
-- 先执行 `ANALYZE <table>;` 再重跑本节。
-- ============================================================================

-- 4.1 本机实测体量
SELECT c.relname AS table_name,
       CASE
         WHEN c.reltuples < 0 AND c.relpages = 0 THEN 0
         WHEN c.reltuples < 0 THEN NULL
         ELSE c.reltuples::bigint
       END AS estimated_rows,
       pg_size_pretty(pg_total_relation_size(c.oid)) AS total_size,
       pg_size_pretty(pg_relation_size(c.oid)) AS heap_size,
       pg_size_pretty(pg_indexes_size(c.oid)) AS index_size,
       s.last_analyze,
       s.last_autoanalyze
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
WHERE n.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN (
    'sys_operation_log',
    'sys_operation_log_archive',
    'sys_login_info',
    'sys_login_info_archive',
    'sys_user',
    'sys_role',
    'sys_user_role',
    'sys_role_menu',
    'sys_role_dept'
  )
ORDER BY pg_total_relation_size(c.oid) DESC;

-- 4.2 是否需要维护窗口（verdict 列是唯一需要人判断的输出）
WITH targets(table_name, row_limit, bytes_limit, blocking_migration) AS (
  VALUES
    ('sys_operation_log',         5000000::bigint, 5368709120::bigint,
     '20261030160000_timestamps_and_log_indexes'),
    ('sys_operation_log_archive', 5000000::bigint, 5368709120::bigint,
     '（归档表，归档写入时也会受表重写影响）'),
    ('sys_login_info',            5000000::bigint, 2147483648::bigint,
     '20261030160000_timestamps_and_log_indexes'),
    ('sys_login_info_archive',    5000000::bigint, 2147483648::bigint,
     '（归档表，归档写入时也会受表重写影响）'),
    ('sys_user',                  200000::bigint,  1073741824::bigint,
     '20261112090000_citext_trgm_generated_column'),
    ('sys_role',                  200000::bigint,  1073741824::bigint,
     '20261112090000_citext_trgm_generated_column'),
    -- 关联表随用户/角色数量增长；重 DDL 同样需要维护窗口
    ('sys_user_role',             1000000::bigint, 1073741824::bigint,
     '（关联表，随用户增长）'),
    ('sys_role_menu',             1000000::bigint, 1073741824::bigint,
     '（关联表，随角色授权增长）'),
    ('sys_role_dept',             1000000::bigint, 1073741824::bigint,
     '（关联表，随角色数据权限增长）')
),
measured AS (
  SELECT t.table_name,
         t.row_limit,
         t.bytes_limit,
         t.blocking_migration,
         c.reltuples,
         c.relpages,
         CASE WHEN c.oid IS NULL THEN NULL
              ELSE pg_total_relation_size(c.oid) END AS total_bytes
  FROM targets t
  LEFT JOIN pg_class c
    ON c.oid = to_regclass(format('public.%I', t.table_name))
)
SELECT table_name,
       -- relpages = 0 表示该表从未写入过任何数据页，可直接当 0 行（新建的归档表）
       CASE
         WHEN total_bytes IS NULL THEN 'missing'
         WHEN reltuples < 0 AND coalesce(relpages, 0) = 0 THEN 'ok'
         WHEN reltuples < 0 THEN 'unknown(先 ANALYZE)'
         WHEN reltuples > row_limit OR total_bytes > bytes_limit
           THEN 'needs_maintenance_window'
         ELSE 'ok'
       END AS verdict,
       CASE
         WHEN reltuples < 0 AND coalesce(relpages, 0) = 0 THEN 0
         WHEN reltuples < 0 THEN NULL
         ELSE reltuples::bigint
       END AS estimated_rows,
       CASE WHEN total_bytes IS NULL THEN NULL
            ELSE pg_size_pretty(total_bytes) END AS total_size,
       CASE
         WHEN total_bytes IS NULL THEN NULL
         WHEN reltuples > row_limit AND total_bytes > bytes_limit
           THEN format('行数 %s > %s 且体积超限', reltuples::bigint, row_limit)
         WHEN reltuples > row_limit
           THEN format('行数 %s > %s', reltuples::bigint, row_limit)
         WHEN total_bytes > bytes_limit
           THEN format('体积 %s > %s', pg_size_pretty(total_bytes), pg_size_pretty(bytes_limit))
       END AS reason,
       blocking_migration
FROM measured
ORDER BY CASE
           WHEN total_bytes IS NULL THEN 3
           WHEN reltuples > row_limit OR total_bytes > bytes_limit THEN 0
           WHEN reltuples < 0 AND coalesce(relpages, 0) = 0 THEN 1
           WHEN reltuples < 0 THEN 2
           ELSE 1
         END,
         total_bytes DESC NULLS LAST;


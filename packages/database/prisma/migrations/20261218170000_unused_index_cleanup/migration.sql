-- #194：复核并清理空转/冗余索引（2026-12-18）
--
-- 证据：本地 pg_stat_user_indexes 对这些索引全部 0 命中；但本地流量极低，
-- 0 命中不能单独作为依据，下面每条都附代码查询路径的核对结论。
-- 生产采集：DATABASE_URL=... pnpm audit:indexes（pg_stat_statements 已由
-- 20261218150000_pg_stat_statements 迁移启用）。
--
-- 生产大表（sys_user、归档表）建议先在维护窗口并发删除，迁移内 IF EXISTS
-- 随后为 no-op，避免 DROP INDEX 的排他锁排在长事务后面：
--   DROP INDEX CONCURRENTLY IF EXISTS "sys_user_username_status_idx";
--   DROP INDEX CONCURRENTLY IF EXISTS "sys_user_dept_id_idx";
--   DROP INDEX CONCURRENTLY IF EXISTS "sys_login_info_archive_login_time_idx";
--   DROP INDEX CONCURRENTLY IF EXISTS "sys_operation_log_archive_operation_time_idx";
--
-- sys_user
--   sys_user_username_status_idx(username, status)
--     登录与用户名唯一性检查都只按 username 查，且带 deleted_at IS NULL，
--     由部分唯一索引 sys_user_username_active_key(username) 完全覆盖；
--     全仓没有 username + status 的联合条件。
--   sys_user_dept_id_idx(dept_id)
--     数据权限与部门用户计数都经软删除扩展带上 deleted_at IS NULL，由
--     sys_user_dept_status_time_active_idx(dept_id, status, ...) 前缀覆盖；
--     只有物理删除部门时的外键校验会用到，软删除是常态，且删除前已确认无用户。
--
-- sys_dept / sys_menu / sys_role（配置级小表）
--   sys_dept_parent_id_idx：应用层按 parent_id 的读取都带 deleted_at IS NULL，
--     由 sys_dept_parent_name_unique(parent_id, dept_name) 前缀覆盖；物理删除
--     触发器虽不带该条件，但小表顺序扫描成本可忽略。
--   sys_dept_order_num_idx / sys_menu_order_num_idx / sys_role_role_sort_idx：
--     只服务无过滤的全量 ORDER BY，规划器本来就走顺序扫描。
--   sys_dept_status_idx / sys_role_status_idx：status 只有 0/1，相关查询几乎
--     命中全表（部门/角色选项只取启用项），选择性太低。
--   sys_menu_status_menu_type_idx：菜单树先全量加载再在内存按 status/menuType
--     过滤（必须保留停用父节点下的启用子节点），SQL 层没有这两个条件。
--   sys_menu_parent_id_idx：只有删除前的子菜单计数使用，小表且低频。
--
-- sys_privacy_consent
--   sys_privacy_consent_policy_version_idx、sys_privacy_consent_consented_at_idx：
--   该表只有登录时的 createMany(skipDuplicates)，没有任何按版本或时间的读取、
--   清理任务（schema 旧注释里的「保留期清理」并未实现）；唯一约束
--   (user_id, policy_version) 已覆盖同一用户同版本的幂等判断。
--
-- 归档表
--   sys_login_info_archive_login_time_idx、sys_operation_log_archive_operation_time_idx：
--   归档数据只被账号导出读取：登录归档按 username 过滤、操作归档按 user_id 过滤，
--   再按业务时间倒序取前 N 条；单列时间索引既不服务过滤，还会让规划器误以为
--   可以靠索引排序。归档表清理走 archived_at 索引（保留）。
--
-- 保留说明：sys_user_status_idx（用户列表唯一以 status 开头的索引）、日志表的
-- time_id / status_time / business_time、归档表 archived_at、死信表 create_time、
-- 关系表反向索引与全部 trgm 索引不在本次删除范围。

DROP INDEX IF EXISTS "sys_dept_parent_id_idx";
DROP INDEX IF EXISTS "sys_dept_order_num_idx";
DROP INDEX IF EXISTS "sys_dept_status_idx";
DROP INDEX IF EXISTS "sys_menu_parent_id_idx";
DROP INDEX IF EXISTS "sys_menu_order_num_idx";
DROP INDEX IF EXISTS "sys_menu_status_menu_type_idx";
DROP INDEX IF EXISTS "sys_role_status_idx";
DROP INDEX IF EXISTS "sys_role_role_sort_idx";
DROP INDEX IF EXISTS "sys_user_username_status_idx";
DROP INDEX IF EXISTS "sys_user_dept_id_idx";
DROP INDEX IF EXISTS "sys_privacy_consent_policy_version_idx";
DROP INDEX IF EXISTS "sys_privacy_consent_consented_at_idx";
DROP INDEX IF EXISTS "sys_login_info_archive_login_time_idx";
DROP INDEX IF EXISTS "sys_operation_log_archive_operation_time_idx";

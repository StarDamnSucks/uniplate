-- 升级前预检 / 显式快照：旧版权限字段（sys_user.role_id / sys_role.dept_id_set）
--
-- 背景：
--   20260627152723 迁移直接 DROP sys_user.role_id，20260711153034 迁移直接
--   DROP sys_role.dept_id_set，二者都没有回填 sys_user_role / sys_role_dept。
--
-- 自动回填：
--   `20260626000000_backfill_legacy_authz`（时间戳位于两次 DROP 之前）会在
--   `prisma migrate deploy` 时自动回填角色关联，并把 dept_id_set 快照到
--   migration_legacy_backup，由 `20261109090000_restore_legacy_authz` 恢复。
--
-- ⚠️ 重要前提（勿再写成「标准升级不依赖手工脚本」）：
--   20260626000000 的回填读取的是 `sys_user.role_id` 列。该列已被
--   `20260627152723` 迁移 DROP，因此**对已越过该 DROP 的库，回填是 no-op**；
--   `20260626000000` 也只快照 `dept_id_set`，从不写 `sys_user_role` 快照。
--   结果是：`sys_user_role` 快照的唯一可靠来源，是本脚本在升级前手工执行。
--   `20261110100000_legacy_authz_audit` 只能事后告警，严格模式见
--   `20261112091000_legacy_authz_audit_strict`。
--
-- 本脚本的用途（对旧库为必需，对全新/已升级库为可选的核对手段）：
--   1. 维护窗口前显式生成一份快照，便于回滚/核对；
--   2. 旧列已被删除但新表为空时主动失败，提示从备份恢复；
--   3. 从旧备份恢复（db-restore）后核对数据是否完整。
--
-- 用法（由与 `prisma migrate` 相同的数据库角色执行，需要 CREATE SCHEMA 权限）：
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/database/prisma/preflight/preflight-legacy-authz.sql
--
-- 全新库（尚未 migrate）执行本脚本不会创建任何快照，也不会报错。
-- 升级验证完成后可删除快照（含用户→角色映射，不宜长期保留）：
--   DROP SCHEMA migration_legacy_backup CASCADE;

BEGIN;

DO $$
DECLARE
    has_role_id BOOLEAN;
    has_dept_id_set BOOLEAN;
    has_deleted_at BOOLEAN;
    has_deleted BOOLEAN;
    user_active TEXT;
    role_active TEXT;
    active_users BIGINT;
    role_links BIGINT;
    missing_links BIGINT;
    users_without_roles BIGINT;
    missing_dept_roles BIGINT;
    snapshot_user_roles BIGINT := 0;
    snapshot_role_depts BIGINT := 0;
BEGIN
    -- 全新库尚未执行迁移：没有业务表可检查，直接跳过
    IF to_regclass('public.sys_user') IS NULL THEN
        RAISE NOTICE '未检测到 sys_user（全新库），跳过 legacy authz preflight';
        RETURN;
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sys_user'
          AND column_name = 'role_id'
    ) INTO has_role_id;

    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'sys_role'
          AND column_name = 'dept_id_set'
    ) INTO has_dept_id_set;

    -- 历史版本同时存在 deleted 布尔列与 deleted_at 时间戳列，
    -- 预检必须兼容两种状态（deleted_at 是 20260703220000 才加的）。
    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'sys_user'
          AND column_name = 'deleted_at'
    ) INTO has_deleted_at;
    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'sys_user'
          AND column_name = 'deleted'
    ) INTO has_deleted;
    user_active := CASE
        WHEN has_deleted_at THEN 'u.deleted_at IS NULL'
        WHEN has_deleted THEN 'u.deleted = false'
        ELSE 'TRUE'
    END;

    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'sys_role'
          AND column_name = 'deleted_at'
    ) INTO has_deleted_at;
    SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'sys_role'
          AND column_name = 'deleted'
    ) INTO has_deleted;
    role_active := CASE
        WHEN has_deleted_at THEN 'r.deleted_at IS NULL'
        WHEN has_deleted THEN 'r.deleted = false'
        ELSE 'TRUE'
    END;

    IF has_role_id THEN
        -- 用户角色旧值快照；已存在时保留上一次快照，避免重复执行覆盖
        CREATE SCHEMA IF NOT EXISTS migration_legacy_backup;
        CREATE TABLE IF NOT EXISTS migration_legacy_backup.sys_user_role (
            user_id BIGINT NOT NULL,
            role_id BIGINT NOT NULL,
            PRIMARY KEY (user_id, role_id)
        );

        -- 只快照未删除用户，已删除用户的角色关联没有恢复意义
        EXECUTE format(
            'INSERT INTO migration_legacy_backup.sys_user_role (user_id, role_id)
             SELECT DISTINCT u.user_id, u.role_id
             FROM public.sys_user u
             WHERE u.role_id IS NOT NULL AND %s
             ON CONFLICT DO NOTHING',
            user_active
        );

        -- 旧列有值但快照缺失时主动失败，提示先修复/备份
        EXECUTE format(
            'SELECT count(*) FROM public.sys_user u
             WHERE u.role_id IS NOT NULL AND %s
               AND NOT EXISTS (
                   SELECT 1
                   FROM migration_legacy_backup.sys_user_role b
                   WHERE b.user_id = u.user_id AND b.role_id = u.role_id
               )',
            user_active
        ) INTO missing_links;

        IF missing_links > 0 THEN
            RAISE EXCEPTION
                '旧版 sys_user.role_id 有 % 条无法写入快照，请先检查 migration_legacy_backup 权限后重试', missing_links;
        END IF;
    END IF;

    IF has_dept_id_set THEN
        -- 角色自定义部门旧值快照
        CREATE SCHEMA IF NOT EXISTS migration_legacy_backup;
        CREATE TABLE IF NOT EXISTS migration_legacy_backup.sys_role_dept (
            role_id BIGINT NOT NULL,
            dept_id BIGINT NOT NULL,
            PRIMARY KEY (role_id, dept_id)
        );

        -- 旧字段是逗号分隔的部门 ID 字符串，逐项解析并忽略非法片段
        EXECUTE format(
            'INSERT INTO migration_legacy_backup.sys_role_dept (role_id, dept_id)
             SELECT DISTINCT r.role_id, part::BIGINT
             FROM public.sys_role r
             CROSS JOIN LATERAL regexp_split_to_table(
                 COALESCE(r.dept_id_set, ''''), ''\s*,\s*''
             ) AS part
             WHERE %s AND part ~ ''^\d+$''
             ON CONFLICT DO NOTHING',
            role_active
        );
    END IF;

    -- 没有旧列可回填时，检查是否已经发生“角色关联全空”的旧库
    IF NOT has_role_id THEN
        EXECUTE format(
            'SELECT count(*) FROM public.sys_user u WHERE %s',
            user_active
        ) INTO active_users;
        SELECT count(*) INTO role_links FROM public.sys_user_role;

        IF active_users > 0 AND role_links = 0 THEN
            RAISE EXCEPTION
                '检测到 sys_user.role_id 已删除且 sys_user_role 为空：该库可能已丢失角色关联，请先从备份恢复或联系管理员';
        END IF;

        -- 部分丢失不会让 role_links=0，必须逐用户检查；否则升级后会表现为
        -- 「能登录但没有菜单/数据范围为空」。合法无角色用户也会被列出，
        -- 用于人工确认，不直接中断升级。
        EXECUTE format(
            'SELECT count(*) FROM public.sys_user u
             WHERE %s
               AND NOT EXISTS (
                   SELECT 1 FROM public.sys_user_role ur WHERE ur.user_id = u.user_id
               )',
            user_active
        ) INTO users_without_roles;
        IF users_without_roles > 0 THEN
            RAISE WARNING
                '检测到 % 个活跃用户没有任何角色关联：若升级前并非如此，可能已丢失角色授权，请从备份核对',
                users_without_roles;
        END IF;
    END IF;

    -- sys_role_dept 已存在时，检查 dataScope=2 但零部门的角色（会被解析为 denyAll）
    IF to_regclass('public.sys_role_dept') IS NOT NULL THEN
        EXECUTE format(
            'SELECT count(*) FROM public.sys_role r
             WHERE r.data_scope = 2 AND %s
               AND NOT EXISTS (
                   SELECT 1 FROM public.sys_role_dept rd WHERE rd.role_id = r.role_id
               )',
            role_active
        ) INTO missing_dept_roles;

        IF missing_dept_roles > 0 THEN
            RAISE WARNING
                '检测到 % 个 dataScope=2 但没有任何部门的角色，这些角色会 denyAll，请核对 sys_role_dept', missing_dept_roles;
        END IF;
    END IF;

    -- 快照表可能不存在；必须用动态 SQL 读取，否则 CASE 中未命中的
    -- 子查询仍会在解析期报 relation does not exist。
    IF to_regclass('migration_legacy_backup.sys_user_role') IS NOT NULL THEN
        EXECUTE 'SELECT count(*) FROM migration_legacy_backup.sys_user_role'
        INTO snapshot_user_roles;
    END IF;
    IF to_regclass('migration_legacy_backup.sys_role_dept') IS NOT NULL THEN
        EXECUTE 'SELECT count(*) FROM migration_legacy_backup.sys_role_dept'
        INTO snapshot_role_depts;
    END IF;

    RAISE NOTICE 'legacy authz preflight 完成：user_role 快照 % 行，role_dept 快照 % 行',
        snapshot_user_roles, snapshot_role_depts;
END $$;

COMMIT;

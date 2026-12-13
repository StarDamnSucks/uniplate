-- 在删除旧版权限字段之前自动回填（修复历史迁移的升级路径）
--
-- 背景：20260627152723 直接 DROP sys_user.role_id，20260711153034 直接
-- DROP sys_role.dept_id_set，都没有回填 sys_user_role / sys_role_dept。
-- 本迁移的时间戳位于两者之前：
--   - 尚未升级的旧库：先于 DROP 执行，自动回填角色关联，并把
--     dept_id_set 解析后快照到 migration_legacy_backup.sys_role_dept，
--     由 20261109090000_restore_legacy_authz 在 sys_role_dept 建表后恢复；
--   - 已经升级过的库：Prisma 会补应用本迁移，此时旧列已不存在，
--     to_jsonb(...) 取不到值，本迁移为 no-op（数据已丢失的库需从备份恢复）；
--   - 全新库：没有历史数据，本迁移为 no-op，不会创建多余 schema。
--
-- 使用 to_jsonb(row)->>'col' 读取可能不存在的列，兼容 deleted/deleted_at
-- 两种软删除表示，无需动态 SQL。

DO $$
BEGIN
    IF to_regclass('public.sys_user') IS NULL THEN
        RETURN;
    END IF;

    -- 角色关联直接回填到关联表（该表自 init 迁移起就存在）
    INSERT INTO public.sys_user_role (user_id, role_id)
    SELECT u.user_id, (to_jsonb(u)->>'role_id')::BIGINT
    FROM public.sys_user u
    INNER JOIN public.sys_role r
        ON r.role_id = (to_jsonb(u)->>'role_id')::BIGINT
    WHERE (to_jsonb(u)->>'role_id') ~ '^\d+$'
      AND (to_jsonb(u)->>'deleted')::BOOLEAN IS NOT TRUE
      AND (to_jsonb(u)->>'deleted_at') IS NULL
    ON CONFLICT DO NOTHING;

    -- 自定义数据权限部门先快照；此时 sys_role_dept 尚未创建
    IF EXISTS (
        SELECT 1
        FROM public.sys_role r
        WHERE COALESCE(to_jsonb(r)->>'dept_id_set', '') ~ '\d'
          AND (to_jsonb(r)->>'deleted')::BOOLEAN IS NOT TRUE
          AND (to_jsonb(r)->>'deleted_at') IS NULL
    ) THEN
        CREATE SCHEMA IF NOT EXISTS migration_legacy_backup;
        CREATE TABLE IF NOT EXISTS migration_legacy_backup.sys_role_dept (
            role_id BIGINT NOT NULL,
            dept_id BIGINT NOT NULL,
            PRIMARY KEY (role_id, dept_id)
        );

        INSERT INTO migration_legacy_backup.sys_role_dept (role_id, dept_id)
        SELECT DISTINCT r.role_id, part::BIGINT
        FROM public.sys_role r
        CROSS JOIN LATERAL regexp_split_to_table(
            COALESCE(to_jsonb(r)->>'dept_id_set', ''),
            '\s*,\s*'
        ) AS part
        WHERE (to_jsonb(r)->>'deleted')::BOOLEAN IS NOT TRUE
          AND (to_jsonb(r)->>'deleted_at') IS NULL
          AND part ~ '^\d+$'
        ON CONFLICT DO NOTHING;
    END IF;
END $$;

-- 恢复旧版权限字段的快照（配套 docs/database/preflight-legacy-authz.sql）
--
-- 历史迁移 20260627152723 删除了 sys_user.role_id，20260711153034 删除了
-- sys_role.dept_id_set，但都没有回填新关联表。升级旧库时：
--   1. 升级前执行 docs/database/preflight-legacy-authz.sql，把旧值快照到
--      migration_legacy_backup.sys_user_role / sys_role_dept；
--   2. 本迁移在所有历史迁移之后执行，把快照写入 sys_user_role 与
--      sys_role_dept（幂等，ON CONFLICT DO NOTHING）。
--
-- 全新库没有快照 schema，本迁移为 no-op。

DO $$
BEGIN
    IF to_regclass('migration_legacy_backup.sys_user_role') IS NOT NULL THEN
        INSERT INTO public.sys_user_role (user_id, role_id)
        SELECT b.user_id, b.role_id
        FROM migration_legacy_backup.sys_user_role b
        INNER JOIN public.sys_user u
            ON u.user_id = b.user_id
           AND u.deleted_at IS NULL
        INNER JOIN public.sys_role r
            ON r.role_id = b.role_id
           AND r.deleted_at IS NULL
        ON CONFLICT DO NOTHING;
    END IF;

    IF to_regclass('migration_legacy_backup.sys_role_dept') IS NOT NULL THEN
        INSERT INTO public.sys_role_dept (role_id, dept_id)
        SELECT b.role_id, b.dept_id
        FROM migration_legacy_backup.sys_role_dept b
        INNER JOIN public.sys_role r
            ON r.role_id = b.role_id
           AND r.deleted_at IS NULL
        INNER JOIN public.sys_dept d
            ON d.dept_id = b.dept_id
           AND d.deleted_at IS NULL
        ON CONFLICT DO NOTHING;
    END IF;
END $$;

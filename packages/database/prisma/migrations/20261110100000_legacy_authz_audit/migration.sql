-- 旧库角色关联丢失审计
--
-- 20260626000000_backfill_legacy_authz 对「旧列已被历史迁移删除」的库是 no-op，
-- 预检也可能因库中已存在部分 sys_user_role 记录而漏报。这里在迁移链末尾
-- 显式检查活跃用户是否完全没有角色关联，并把结果输出到 migrate deploy 日志。
--
-- 合法无角色用户（API 允许不分配角色）也会被列出，因此只告警、不阻断升级；
-- 若升级前不存在此类用户，运维应从备份核对 sys_user_role。

DO $$
DECLARE
    active_users BIGINT;
    users_without_roles BIGINT;
    has_snapshot BOOLEAN;
BEGIN
    IF to_regclass('public.sys_user') IS NULL
       OR to_regclass('public.sys_user_role') IS NULL THEN
        RETURN;
    END IF;

    SELECT count(*) INTO active_users
    FROM public.sys_user
    WHERE deleted_at IS NULL;

    IF active_users = 0 THEN
        RETURN;
    END IF;

    SELECT count(*) INTO users_without_roles
    FROM public.sys_user u
    WHERE u.deleted_at IS NULL
      AND NOT EXISTS (
          SELECT 1
          FROM public.sys_user_role ur
          WHERE ur.user_id = u.user_id
      );

    IF users_without_roles > 0 THEN
        has_snapshot :=
            to_regclass('migration_legacy_backup.sys_user_role') IS NOT NULL;

        IF has_snapshot THEN
            RAISE WARNING
                '检测到 % 个活跃用户没有任何角色关联（库中存在 legacy 快照，请核对快照是否已完整恢复）',
                users_without_roles;
        ELSE
            RAISE WARNING
                '检测到 % 个活跃用户没有任何角色关联，且不存在 migration_legacy_backup.sys_user_role 快照；若这些用户升级前有角色，角色授权可能已在历史 DROP 中丢失，请从备份恢复',
                users_without_roles;
        END IF;
    END IF;
END $$;

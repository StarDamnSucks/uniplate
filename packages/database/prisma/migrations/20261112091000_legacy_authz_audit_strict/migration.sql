-- 旧库角色关联丢失审计（严格模式）
--
-- 背景：`20261110100000_legacy_authz_audit` 只 RAISE WARNING。`migrate deploy`
-- 输出里一行 warning 极易被忽略，表现却是升级后「能登录但没有菜单、
-- dataScope 解析为空」。这里提供可配置的阻断开关：
--
--   ALTER ROLE uniplate_migrator SET uniplate.legacy_authz_strict = '1';
--
-- Prisma 迁移在独立会话中执行，进程环境变量传不进 PG，因此开关用自定义
-- GUC（`current_setting('uniplate.legacy_authz_strict', true)`）而不是 env。
-- 该设置在角色级持久生效，只对之后新建的会话起作用；恢复：
--
--   ALTER ROLE uniplate_migrator RESET uniplate.legacy_authz_strict;
--
-- 为什么新增迁移而不是改 20261110100000：历史迁移已 applied，改动会改变
-- checksum，`migrate deploy` 会在生产直接报错。
--
-- 严格模式下同时输出受影响用户名，便于与备份比对。

DO $$
DECLARE
    strict_mode TEXT := current_setting('uniplate.legacy_authz_strict', true);
    active_users BIGINT;
    users_without_roles BIGINT;
    has_snapshot BOOLEAN;
    sample_names TEXT;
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

    SELECT count(*), string_agg(u.username::text, ', ' ORDER BY u.user_id)
      INTO users_without_roles, sample_names
    FROM public.sys_user u
    WHERE u.deleted_at IS NULL
      AND NOT EXISTS (
          SELECT 1
          FROM public.sys_user_role ur
          WHERE ur.user_id = u.user_id
      );

    IF users_without_roles = 0 THEN
        RETURN;
    END IF;

    has_snapshot :=
        to_regclass('migration_legacy_backup.sys_user_role') IS NOT NULL;

    IF has_snapshot THEN
        RAISE WARNING
            '检测到 % 个活跃用户没有任何角色关联（存在 legacy 快照，请核对是否已完整恢复）：%',
            users_without_roles, sample_names;
    ELSE
        RAISE WARNING
            '检测到 % 个活跃用户没有任何角色关联，且不存在 migration_legacy_backup.sys_user_role 快照；若这些用户升级前有角色，授权可能已在历史 DROP 中丢失：%',
            users_without_roles, sample_names;
    END IF;

    IF strict_mode = '1' THEN
        RAISE EXCEPTION
            'LEGACY_AUTHZ_STRICT：% 个活跃用户没有角色关联，已按严格模式阻断升级。请核对备份中的 sys_user_role 后重试；确认这些用户本就没有角色时，执行 ALTER ROLE <migrator> RESET uniplate.legacy_authz_strict 后重跑',
            users_without_roles;
    END IF;
END $$;

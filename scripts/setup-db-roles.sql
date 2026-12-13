-- 数据库角色模板：migrator（迁移 + seed）/ app（API）/ audit（审计只读）
-- 由 DBA 或超级用户执行；执行者需能 CREATE ROLE，并为 migrator 配置默认权限。
-- 用法（dbname 必须与 DATABASE_URL 的实际库名一致；Prisma URL 的 ?schema=public
-- psql 不识别，必须先用 ${DATABASE_URL%%\?*} 去掉查询串，或改用 PGDATABASE +
-- 显式连接参数）：
--   export MIGRATOR_PASSWORD=... APP_PASSWORD=... AUDIT_PASSWORD=...
--   psql "${DATABASE_URL%%\?*}" \
--     -v dbname=uniplate \
--     -f scripts/setup-db-roles.sql
-- 密码只从环境变量读取，不进入命令行参数或进程列表。
-- 注意：
--   - 角色已存在时下面只跳过创建，不会轮换密码；轮换请用 ALTER ROLE ... PASSWORD。
--   - ALTER DEFAULT PRIVILEGES ... FOR ROLE uniplate_migrator 要求执行者是
--     uniplate_migrator 的成员或超级用户，否则会因权限不足失败。
--   - REVOKE 只有以对象属主身份执行才可靠（超级用户可代为执行）。
--   - 空库执行时日志表相关语句会被跳过；migrate 后需重跑本模板补显式表授权。
--   - \getenv 在环境变量未设置时不会定义对应 psql 变量（不是置为空串）；随后
--     的 \if :{?var} 检查与空值校验会统一报错退出。变量已设置但为空同样被拦截。
--   - 密码只从环境变量读取：下面先 \unset 再 \getenv，-v 参数或 .psqlrc 预设的
--     同名变量会被清除，不能绕过环境变量。
--   - 模板自带 BEGIN/COMMIT，整体单事务。不能用外层 BEGIN ... ROLLBACK 包裹做
--     dry-run：内层 COMMIT 会提交外层事务。dry-run 请在一次性测试库/容器中执行。

\set ON_ERROR_STOP on

-- 清除 -v / .psqlrc 可能预设的变量，确保只从环境变量读取密码
\unset migrator_password
\unset app_password
\unset audit_password

-- 从环境变量读取密码；未设置时变量不存在，随后由存在性与非空校验统一拦截
\getenv migrator_password MIGRATOR_PASSWORD
\getenv app_password APP_PASSWORD
\getenv audit_password AUDIT_PASSWORD

-- 变量必须提供且非空；缺失时以非 0 状态退出（在任何 DDL / 事务之前，避免留下部分角色）
\if :{?migrator_password}
\else
DO $$ BEGIN RAISE EXCEPTION '缺少 migrator_password'; END $$;
\endif
SELECT :'migrator_password' = '' AS migrator_password_empty \gset
\if :migrator_password_empty
DO $$ BEGIN RAISE EXCEPTION '缺少 migrator_password'; END $$;
\endif

\if :{?app_password}
\else
DO $$ BEGIN RAISE EXCEPTION '缺少 app_password'; END $$;
\endif
SELECT :'app_password' = '' AS app_password_empty \gset
\if :app_password_empty
DO $$ BEGIN RAISE EXCEPTION '缺少 app_password'; END $$;
\endif

\if :{?audit_password}
\else
DO $$ BEGIN RAISE EXCEPTION '缺少 audit_password'; END $$;
\endif
SELECT :'audit_password' = '' AS audit_password_empty \gset
\if :audit_password_empty
DO $$ BEGIN RAISE EXCEPTION '缺少 audit_password'; END $$;
\endif

\if :{?dbname}
\else
DO $$ BEGIN RAISE EXCEPTION '缺少 dbname'; END $$;
\endif
SELECT :'dbname' = '' AS dbname_empty \gset
\if :dbname_empty
DO $$ BEGIN RAISE EXCEPTION '缺少 dbname'; END $$;
\endif

-- 变量检查通过后整体放入事务：任一语句失败都会回滚，不留下部分角色/授权
BEGIN;

SELECT format('CREATE ROLE uniplate_migrator LOGIN PASSWORD %L', :'migrator_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uniplate_migrator')\gexec

SELECT format('CREATE ROLE uniplate_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uniplate_app')\gexec

SELECT format('CREATE ROLE uniplate_audit LOGIN PASSWORD %L', :'audit_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uniplate_audit')\gexec

-- migrator 需要数据库级 CREATE（citext 是 trusted extension）与 schema CREATE
GRANT CONNECT, CREATE ON DATABASE :"dbname" TO uniplate_migrator;
GRANT CONNECT ON DATABASE :"dbname" TO uniplate_app, uniplate_audit;
GRANT USAGE, CREATE ON SCHEMA public TO uniplate_migrator;
GRANT USAGE ON SCHEMA public TO uniplate_app, uniplate_audit;

-- migrator 未来创建的对象自动授权给 app（必须先于显式表授权执行；
-- 执行者需为 migrator 成员或超级用户）
ALTER DEFAULT PRIVILEGES FOR ROLE uniplate_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO uniplate_app;
ALTER DEFAULT PRIVILEGES FOR ROLE uniplate_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO uniplate_app;

-- app：业务表读写、序列使用（序列不授予 UPDATE，保持最小权限）
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO uniplate_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO uniplate_app;

-- 在线日志表需要 UPDATE（FOR UPDATE SKIP LOCKED 行锁）；归档表只允许追加。
-- 空库（尚未 migrate）时这些表不存在，逐表判断跳过，保证模板可先行执行。
DO $$
BEGIN
  IF to_regclass('public.sys_operation_log') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, DELETE, UPDATE ON public.sys_operation_log TO uniplate_app';
  END IF;
  IF to_regclass('public.sys_login_info') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, DELETE, UPDATE ON public.sys_login_info TO uniplate_app';
  END IF;
  IF to_regclass('public.sys_operation_log_archive') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, INSERT ON public.sys_operation_log_archive TO uniplate_app';
    EXECUTE 'REVOKE UPDATE, DELETE ON public.sys_operation_log_archive FROM uniplate_app';
  END IF;
  IF to_regclass('public.sys_login_info_archive') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT, INSERT ON public.sys_login_info_archive TO uniplate_app';
    EXECUTE 'REVOKE UPDATE, DELETE ON public.sys_login_info_archive FROM uniplate_app';
  END IF;
  -- 迁移元数据表只允许 app 读取，禁止改写迁移历史
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON public._prisma_migrations FROM uniplate_app';
  END IF;
END;
$$;

-- audit：四张日志表只读（空库时跳过；新增归档表后需补同样的 GRANT）
DO $$
BEGIN
  IF to_regclass('public.sys_operation_log') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.sys_operation_log TO uniplate_audit';
  END IF;
  IF to_regclass('public.sys_login_info') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.sys_login_info TO uniplate_audit';
  END IF;
  IF to_regclass('public.sys_operation_log_archive') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.sys_operation_log_archive TO uniplate_audit';
  END IF;
  IF to_regclass('public.sys_login_info_archive') IS NOT NULL THEN
    EXECUTE 'GRANT SELECT ON public.sys_login_info_archive TO uniplate_audit';
  END IF;
END;
$$;

COMMIT;

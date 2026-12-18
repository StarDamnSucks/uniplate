-- pg_stat_statements 用于回答「哪条 SQL 最贵」，是慢查询基线与索引复核的依据。
--
-- 它要求 shared_preload_libraries 预加载并重启 PostgreSQL（docker-compose*.yml
-- 已配置）。在未预加载的 CI/Testcontainers、迁移账号不是超级用户的生产环境，
-- 或镜像未提供该扩展时，这里只提示并跳过，不阻塞其余迁移；运维可参照
-- docs/database/operations-runbook.md 手动启用。
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE NOTICE '跳过 pg_stat_statements：迁移账号不是超级用户，请由 DBA 执行 CREATE EXTENSION';
  WHEN object_not_in_prerequisite_state THEN
    RAISE NOTICE '跳过 pg_stat_statements：需先加载 shared_preload_libraries 并重启 PostgreSQL';
  WHEN undefined_file THEN
    RAISE NOTICE '跳过 pg_stat_statements：当前 PostgreSQL 镜像未提供该扩展';
END
$$;

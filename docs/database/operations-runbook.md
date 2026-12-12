# 数据库运维 Runbook

面向生产 PostgreSQL 16 的日常运维基线，配合 `packages/database` 与 API 的 Prisma 连接池配置使用。

## 连接池

- **容量公式**：`副本数 × DB_CONNECTION_LIMIT + 迁移/运维连接 < PostgreSQL max_connections`。
  - Prisma 在 URL 未显式指定时注入 `connection_limit`（默认 `20`，来自
    `DB_CONNECTION_LIMIT`）与 `pool_timeout`（默认 `10` 秒，来自 `DB_POOL_TIMEOUT`），
    见 `packages/server-core/src/infrastructure/prisma/prisma.service.ts`。
  - 示例：3 副本 × 20 = 60，另加 `migrate` 服务、备份、监控与 DBA 会话，建议
    `max_connections` 至少 100，并预留 20% 余量。
- **连接数持续接近上限**时：
  1. 先排查泄漏（长事务、未释放的交互式会话、`idle in transaction`）。
  2. 仍不足则引入 PgBouncer（**transaction pooling**）；注意 Prisma 需在 URL 中关闭
     命名预处理语句（`?pgbouncer=true`），并单独评估 `connection_limit`。
  3. 不要通过无限增大 `DB_CONNECTION_LIMIT` 解决，连接数过高会放大内存与上下文切换。
- **外部/托管数据库必须启用 SSL/TLS**：URL 使用 `sslmode=require`（或 `verify-full`
  并配置 CA），禁止明文跨公网连接。
- 迁移与运行时分离：`migrate` 服务使用迁移账号，应用使用只读/读写业务账号。

常用排查 SQL：

```sql
-- 当前连接按状态/用户统计
SELECT usename, state, count(*)
FROM pg_stat_activity
GROUP BY usename, state
ORDER BY count(*) DESC;

-- 长时间空闲事务（应接近 0）
SELECT pid, usename, state, now() - state_change AS idle_duration, query
FROM pg_stat_activity
WHERE state = 'idle in transaction'
ORDER BY idle_duration DESC;

-- 连接上限与使用率
SELECT current_setting('max_connections')::int AS max_connections,
       count(*) AS current_connections,
       round(100.0 * count(*) / current_setting('max_connections')::int, 1) AS pct
FROM pg_stat_activity;
```

## 最小权限

迁移账号与运行账号分离，运行账号不授予 DDL：

```sql
CREATE ROLE uniplate_migrator LOGIN PASSWORD '...';
CREATE ROLE uniplate_app LOGIN PASSWORD '...';

GRANT CONNECT ON DATABASE uniplate TO uniplate_migrator;
GRANT CONNECT ON DATABASE uniplate TO uniplate_app;
-- citext 是 trusted extension，安装需要数据库级 CREATE（否则由 DBA 预装）
GRANT CREATE ON DATABASE uniplate TO uniplate_migrator;
-- schema 属主天然拥有该 schema 的 CREATE；对象属主只对自有对象有 DDL 权限
GRANT USAGE, CREATE ON SCHEMA public TO uniplate_migrator;
GRANT USAGE ON SCHEMA public TO uniplate_app;
-- 默认权限先配置，再补显式表/序列授权
ALTER DEFAULT PRIVILEGES FOR ROLE uniplate_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO uniplate_app;
ALTER DEFAULT PRIVILEGES FOR ROLE uniplate_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO uniplate_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO uniplate_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO uniplate_app;
```

- 迁移使用 `uniplate_migrator`（schema owner 或具备所需 DDL 权限），
  `uniplate_app` 不授予 `CREATE`、`ALTER`、`DROP` 等 DDL 权限。
- `CREATE EXTENSION citext` 是 trusted extension，需要数据库级 `CREATE`（上面的
  `GRANT CREATE ON DATABASE`），否则由 DBA 预装；预装后迁移中的 `IF NOT EXISTS`
  会直接跳过。
- `ALTER TABLE` 需要对象所有权；migrator 不是对象属主时会报
  `must be owner of table`。由 DBA 执行
  `REASSIGN OWNED BY <old_owner> TO uniplate_migrator;`（会转移该角色在当前库的
  全部对象，执行前确认范围），或逐表
  `ALTER TABLE <table> OWNER TO uniplate_migrator;`。
  **`ALTER TABLE ... OWNER TO` 会一并转移该表拥有的索引，以及 serial/identity 列
  背后的序列**，无需单独处理；PostgreSQL 16 **没有** `ALTER INDEX ... OWNER TO`，
  索引属主只能随表转移。只有不依附于表的独立序列（`ALTER SEQUENCE ... OWNED BY
NONE`）才需要单独执行 `ALTER SEQUENCE <sequence> OWNER TO uniplate_migrator;`。
- **属主切换顺序**：先按上面的 SQL 创建并授权 `uniplate_app`，再把 API 的
  `DATABASE_URL` 切到 `uniplate_app` 并验证登录、列表与写入；seed 仍使用
  `uniplate_migrator`（seed 末尾用 `setval` 同步序列，需要序列 `UPDATE`，不为 app
  放宽该权限）。确认运行正常后，最后才执行 `REASSIGN OWNED` 或
  `ALTER TABLE ... OWNER TO uniplate_migrator`。如果必须
  先把对象转给 migrator，应在转移前给旧属主保留显式权限（或保留角色成员关系），
  避免转移期间 API 因失去对象权限而中断。
- `uniplate_migrator` 建议附加超时保护：
  ```sql
  ALTER ROLE uniplate_migrator SET lock_timeout = '5s';
  ALTER ROLE uniplate_migrator SET statement_timeout = '60s';
  ```
  注意 role 级 `statement_timeout = '60s'` 会让 A 批的大表 citext 重写直接超时中止。
  维护窗口内按 `migration-runbook.md`「升级前」第 4 步临时
  `ALTER ROLE uniplate_migrator SET statement_timeout = 0`，迁移完成后显式
  `ALTER ROLE uniplate_migrator SET statement_timeout = '60s'` 恢复（不要用
  `RESET`，否则会回落到实例默认值）；`lock_timeout` 保持 5s，避免锁队列堆积。
- `ALTER DEFAULT PRIVILEGES` 的 `FOR ROLE` 指定**未来由哪个角色创建的对象**适用默认
  权限。执行者必须是 `uniplate_migrator` 的成员或超级用户，否则会因无权修改目标角色
  的默认权限而失败。上面的语句必须以 `uniplate_migrator` 身份执行；若以 DBA 等其他
  角色执行，必须显式保留 `FOR ROLE uniplate_migrator`（或对每个迁移账号分别配置），
  否则默认权限会记到执行者名下，migrator 新建的表/序列不会自动授权给 `uniplate_app`。
  默认权限应先于显式表 `GRANT` 配置，避免后续新建对象漏授权。
- 只读报表/监控账号另建，仅授予 `CONNECT` + `USAGE` + `SELECT`（或使用只读事务
  `default_transaction_read_only = on`）。
- 定期审计角色与授权：
  ```sql
  SELECT grantee, table_schema, table_name, privilege_type
  FROM information_schema.role_table_grants
  WHERE grantee = 'uniplate_app'
  ORDER BY table_name, privilege_type;
  ```
- 连接串与密码通过 `.env.prod` / 密钥管理注入，不入库、不写日志；
  轮换后同步更新 `migrate` 与 API 服务。
- 生产 compose 强制按服务拆分连接串：`migrate` / `seed` 读取必填的
  `MIGRATOR_DATABASE_URL`，`api` 读取必填的 `APP_DATABASE_URL`；缺少任一变量
  compose 直接拒绝启动，不再回退 `POSTGRES_USER` 单账号连接。
  注意：compose 的 `:?` 插值对 `down` / `logs` 等命令同样生效，`.env.prod`
  必须始终保留这两个变量（值可保持不变），否则停栈也会报错。

### 角色模板

仓库提供 `scripts/setup-db-roles.sql`，一次性创建三角色并完成授权。`CREATE ROLE` 与
`ALTER DEFAULT PRIVILEGES ... FOR ROLE` 需要管理员权限，必须由 DBA 或超级用户执行：

```bash
export MIGRATOR_PASSWORD=...
export APP_PASSWORD=...
export AUDIT_PASSWORD=...
psql "${DATABASE_URL%%\?*}" \
  -v dbname=uniplate \
  -f scripts/setup-db-roles.sql
```

- **密码只从环境变量/secret 管理器读取**：模板先 `\unset` 再 `\getenv` 读取
  `MIGRATOR_PASSWORD` / `APP_PASSWORD` / `AUDIT_PASSWORD`，`-v` 参数或 `.psqlrc`
  预设的同名变量会被清除；不要用 `-v xxx_password=` 写在命令行上（会进入 shell
  历史与进程列表）。缺失或为空时模板直接退出。
- **必须去掉 Prisma URL 的 `?schema=public`**：`?schema=public` 是 Prisma 专用参数，
  psql 不识别（会把整个串当作库名，连接失败）。用 `"${DATABASE_URL%%\?*}"` 截掉查询串；
  也可改用 `PGDATABASE=uniplate` 并显式传 `-h`/`-U` 等连接参数。
- **`-v dbname=` 必须与 `$DATABASE_URL` 的实际库名一致**：Prisma URL 形如
  `postgresql://.../uniplate?schema=public`，`-v dbname=` 要填真实的 `uniplate`，
  避免 `GRANT ... ON DATABASE` 授错库。
- 角色分工：`prisma migrate deploy` 使用 `uniplate_migrator`；**seed 也使用
  `uniplate_migrator`**（seed 末尾需要 `setval` 同步序列，即序列 `UPDATE` 权限）；
  API 使用 `uniplate_app`（最小权限，不授予序列 `UPDATE`、不授予 DDL）；
  审计/合规查询使用 `uniplate_audit`（四张日志表仅 `SELECT`）。
- 模板只创建缺失角色，**不会轮换已有角色密码**；轮换请显式执行
  `ALTER ROLE <role> PASSWORD '...'`。密码环境变量缺失或为空时模板直接退出。
- 模板是幂等的：空库可先执行（日志表相关语句自动跳过），`migrate deploy` 之后再
  重跑一次补显式表授权。
- 对象属主需 DBA 转移：migrator 不是对象属主时 `ALTER TABLE` 会报
  `must be owner of table`，按上文用 `REASSIGN OWNED BY` 或逐表 `ALTER TABLE ...
OWNER TO uniplate_migrator;` 转移。
- 模板中的 `REVOKE`（归档表禁止 `UPDATE, DELETE`、`_prisma_migrations` 禁止写）
  只有以对象属主身份执行才可靠；若属主不是执行者，先完成属主转移再重跑模板。
- 新增归档表后需补 `GRANT SELECT ON <新表> TO uniplate_audit`（模板只覆盖当前
  四张日志表）。
- 备份/恢复执行顺序：
  1. 备份
  2. 建角色 + 默认权限（执行模板）
  3. 属主转移
  4. `prisma migrate deploy`（`uniplate_migrator`）
  5. 表存在后执行/重跑模板的显式表授权
  6. seed（`uniplate_migrator`）
  7. 启动 API（`uniplate_app`）

  恢复后对象属主可能仍是备份时的角色，需重新确认；归档表重建后要重新执行模板中的
  `REVOKE UPDATE, DELETE ... FROM uniplate_app`，并补 `uniplate_audit` 的 `SELECT`。

## 监控

至少覆盖以下指标，并对阈值配置告警：

| 类别       | 指标/查询                                                        | 建议阈值                               |
| ---------- | ---------------------------------------------------------------- | -------------------------------------- |
| 连接数     | `pg_stat_activity` 总数 / `max_connections`                      | 持续 > 80% 告警                        |
| 慢查询     | `pg_stat_statements` 按 `mean_exec_time`、`total_exec_time` 排序 | 单条均值 > 500ms 复核                  |
| 锁等待     | `pg_locks` 中 `granted = false`、`pg_blocking_pids()`            | 出现即关注，> 30s 告警                 |
| autovacuum | `pg_stat_user_tables.last_autovacuum`、`n_dead_tup`              | 死元组占比 > 20% 处理                  |
| 索引膨胀   | 索引大小 vs 表大小、`pgstatindex`/`pgstattuple`                  | 膨胀 > 30% 评估 `REINDEX CONCURRENTLY` |
| 表膨胀     | `pg_stat_user_tables.n_dead_tup / n_live_tup`                    | 持续增长需调优 autovacuum              |

扩展前置：

- **监控角色权限**：给监控账号授予预置角色 `pg_monitor`（包含 `pg_read_all_stats`、
  `pg_read_all_settings`、`pg_stat_scan_tables`），或至少授予 `pg_read_all_stats`：
  ```sql
  GRANT pg_monitor TO <monitor_role>;
  -- 或最小化：
  GRANT pg_read_all_stats TO <monitor_role>;
  ```
  否则 `pg_stat_activity.query` 对非本人会话只显示 `<insufficient privilege>`，
  `pg_stat_statements` 也只返回该角色本人执行的语句，排障时会缺数据。
- **安装权限**：`pg_stat_statements` 与 `pgstattuple` 在 PostgreSQL 16 都**不是**
  trusted extension，`CREATE EXTENSION` 必须由超级用户/DBA 执行。不要给
  `uniplate_migrator` 或监控账号附加超级用户权限，也不要在迁移或监控脚本中直接
  执行 `CREATE EXTENSION`；由 DBA 预装后，迁移与监控只使用扩展提供的对象。
- `pg_stat_statements` 需要在 `postgresql.conf` 的 `shared_preload_libraries` 中加载并
  重启实例；加载并重启后，仍需在目标库执行
  `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;` 才能查询视图。只执行
  `CREATE EXTENSION` 而未预加载不会开始采集语句统计。
- `pgstattuple` / `pgstatindex` 由 `pgstattuple` 扩展提供，需先由 DBA 执行
  `CREATE EXTENSION IF NOT EXISTS pgstattuple;`，否则表/索引膨胀查询会报函数不存在。
- **授权要覆盖重载解析**：`SELECT * FROM pgstattuple('sys_user')` 里的字符串字面量
  会解析到 `pgstattuple(text)` 重载，因此只授权 `(regclass)` 仍会因权限不足失败。
  若未授予 `pg_monitor`，需把监控角色加入内置角色 `pg_stat_scan_tables`（一次覆盖
  `pgstattuple` / `pgstatindex` 的各重载）：
  ```sql
  GRANT pg_stat_scan_tables TO <monitor_role>;
  ```
  若不能使用该内置角色，则 text 与 regclass 重载都要授权（显式写
  `'sys_user'::regclass` 时走 `(regclass)`）：
  ```sql
  GRANT EXECUTE ON FUNCTION pgstattuple(regclass) TO <monitor_role>;
  GRANT EXECUTE ON FUNCTION pgstattuple(text)     TO <monitor_role>;
  GRANT EXECUTE ON FUNCTION pgstatindex(regclass) TO <monitor_role>;
  GRANT EXECUTE ON FUNCTION pgstatindex(text)     TO <monitor_role>;
  ```

示例查询：

```sql
-- 锁等待与阻塞链
SELECT blocked.pid AS blocked_pid,
       blocking.pid AS blocking_pid,
       now() - blocked.query_start AS wait_duration,
       blocked.query AS blocked_query
FROM pg_stat_activity blocked
JOIN LATERAL unnest(pg_blocking_pids(blocked.pid)) AS blocking(pid) ON true
WHERE cardinality(pg_blocking_pids(blocked.pid)) > 0;

-- 表死元组与最近 autovacuum
SELECT relname, n_live_tup, n_dead_tup,
       round(100.0 * n_dead_tup / GREATEST(n_live_tup + n_dead_tup, 1), 1) AS dead_pct,
       last_autovacuum, last_vacuum
FROM pg_stat_user_tables
ORDER BY n_dead_tup DESC
LIMIT 20;

-- 表与索引大小（日志表重点）
SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) AS total_size
FROM pg_catalog.pg_statio_user_tables
ORDER BY pg_total_relation_size(relid) DESC
LIMIT 20;
```

- **日志表专项**：`sys_operation_log`、`sys_login_info` 持续增长，需定期检查死元组、
  表与索引大小，并结合 API 的 `LOG_RETENTION_DAYS`（默认 180 天，> 0 时过期日志
  每日 03:00 搬入归档表）确认归档任务生效；显式设为 `0` 才会关闭自动归档。
- 日志原生分区与部门 ltree 的暂缓决策、触发阈值见 `docs/database/native-partitioning-decision.md`。
- 迁移后额外检查无效索引（`indisvalid = false`）与未验证约束（`convalidated = false`）。
- 应用侧同步观察 `/health`、Prisma 连接池超时（`pool_timeout`）与 5xx 日志。

## 日志归档

- 在线表：`sys_operation_log`、`sys_login_info`，保留 `LOG_RETENTION_DAYS` 天（默认 180）。
- 归档表：`sys_operation_log_archive`、`sys_login_info_archive`，默认永久保留。
- 每日 03:00 按 `LOG_ARCHIVE_BATCH_SIZE`（默认 5000）分批搬移，每类日志最多
  `LOG_ARCHIVE_MAX_BATCHES`（默认 100）批（操作日志与登录日志各自独立计数）。
- 搬移使用 `FOR UPDATE SKIP LOCKED`，多实例并发时各处理不同行；重复执行幂等。

查询归档：

```sql
SELECT operation_id, username, request_module, operation_time
FROM sys_operation_log_archive
ORDER BY operation_time DESC
LIMIT 100;
```

按合规周期清理归档：

```sql
DELETE FROM sys_operation_log_archive
WHERE operation_time < now() - interval '2 years';

DELETE FROM sys_login_info_archive
WHERE login_time < now() - interval '2 years';
```

大表按时间分片循环删除，避开业务高峰，清理后关注 autovacuum。

- 应用账号 `uniplate_app`：
  - 只用于 API 运行；seed 使用 `uniplate_migrator`（`setval` 同步序列需要序列
    `UPDATE`，不为 app 放宽该权限）。
  - 在线表 `sys_operation_log`、`sys_login_info` 需 `SELECT, DELETE, UPDATE`；
    `FOR UPDATE SKIP LOCKED` 会对选中行加锁，必须包含 `UPDATE` 权限。
  - 归档表 `sys_operation_log_archive`、`sys_login_info_archive` 需 `INSERT` 和
    `SELECT`；`ON CONFLICT (id) DO NOTHING` 需要读取主键判断冲突。
  - 归档表显式 `REVOKE UPDATE, DELETE`，应用只能写入，不能改写或删除归档。
- 审计角色 `uniplate_audit`：四张表仅 `SELECT`。该角色需由 DBA 创建
  （`CREATE ROLE` 需要管理员权限），迁移与 seed 不创建审计角色。
- DBA/清理角色：按合规周期对归档表执行 `DELETE`，仅授予 DBA 或专用清理角色。
- 归档表包含脱敏后的请求参数/响应结果和登录信息，权限按上述最小化授予。

```sql
-- 应用账号：在线表搬移需要 UPDATE（行锁），归档表只需 INSERT + SELECT
GRANT SELECT, DELETE, UPDATE ON sys_operation_log, sys_login_info TO uniplate_app;
GRANT SELECT, INSERT ON sys_operation_log_archive, sys_login_info_archive TO uniplate_app;
-- ON CONFLICT 只读取主键；归档表不允许应用改写/删除
REVOKE UPDATE, DELETE ON sys_operation_log_archive, sys_login_info_archive FROM uniplate_app;

-- 审计角色由 DBA 创建，仅读四张表
CREATE ROLE uniplate_audit LOGIN PASSWORD '...';
GRANT CONNECT ON DATABASE uniplate TO uniplate_audit;
GRANT USAGE ON SCHEMA public TO uniplate_audit;
GRANT SELECT ON sys_operation_log, sys_login_info,
  sys_operation_log_archive, sys_login_info_archive TO uniplate_audit;

-- 清理归档（DBA/清理角色），应用账号不授予 DELETE
GRANT DELETE ON sys_operation_log_archive, sys_login_info_archive TO <cleanup_role>;
```

- 迁移新建归档表后，`ALTER DEFAULT PRIVILEGES` 会按默认规则把
  `SELECT, INSERT, UPDATE, DELETE` 授给 `uniplate_app`，需重新执行上面的
  `REVOKE UPDATE, DELETE ... FROM uniplate_app`（以对象属主身份执行才可靠），
  并补 `GRANT SELECT ON <新归档表> TO uniplate_audit`；直接重跑
  `scripts/setup-db-roles.sql` 可同时完成这两步。
- 搬移失败不会丢数据：单批 CTE 原子回滚，下次任务可重试。

## 备份

### 备份与恢复脚本

compose 部署提供整库快照脚本（对 `postgres` 服务执行，备份目录默认 `backups/`）：

```bash
pnpm db:backup                                      # 输出 backups/<db>-<timestamp>.dump
BACKUP_RETENTION_DAYS=30 pnpm db:backup             # 保留天数，0 表示不自动清理
BACKUP_GLOBALS=true pnpm db:backup                  # 额外输出 globals：角色（含密码哈希）与表空间；仅小写 true 生效
CONFIRM_RESTORE=yes RESTORE_CONFIRM_DB=<db> pnpm db:restore backups/<dump>  # 恢复会覆盖当前库，先停 API
# 目标库仍有非 idle 连接时脚本会拒绝；确认 API 已停止后加 RESTORE_API_STOPPED=1
# 目标库已有业务表时还需 RESTORE_ALLOW_NONEMPTY=1
```

- `db:backup` 使用 `pg_dump -Fc` 并完整校验 dump，文件权限 `600`，备份目录在创建后 `chmod 700`；写入前用 `pg_database_size` + 20% 余量做磁盘空间预检，校验失败保留 `.failed`。
- `BACKUP_GLOBALS` 仅小写 `true` 生效（其他值一律视为关闭）。启用后主 dump 成功后额外执行
  `pg_dumpall --globals-only`，输出 `backups/<db>-<timestamp>.globals.sql`；文件含
  **角色（含密码哈希）与表空间**，但不含库级/模式/表级 GRANT，权限固定 `600`；
  globals 导出为空时退出非 0（此时主 dump 已完成）。globals 只含角色（密码哈希）与
  表空间，**不含 GRANT**；导入已有集群会因角色已存在而报错，应导入全新集群，或先过滤/
  跳过已存在的角色。跨集群恢复时先导入 globals 或创建同名角色，再恢复业务库；恢复后
  仍需执行 `scripts/setup-db-roles.sql` 补齐库级/模式/表级 GRANT。
- `db:restore` 默认拒绝执行，必须显式 `CONFIRM_RESTORE=yes` 并通过
  `RESTORE_CONFIRM_DB=<目标库名>` 二次确认；目标库非空时还必须设置
  `RESTORE_ALLOW_NONEMPTY=1`。
- 恢复前会查询 `pg_stat_activity`：目标库存在非 `idle` 连接时直接拒绝；确认 API 已停止、仅剩连接池空闲连接时设置 `RESTORE_API_STOPPED=1` 跳过该检查。
- 恢复流程不会直接在目标库上 `DROP SCHEMA`：脚本先恢复到一个临时库，
  `pg_restore --single-transaction --exit-on-error` 成功后再把原库重命名为
  `<db>_pre_<timestamp>` 备份库、临时库重命名为目标库。脚本使用 `restoring → switching → done`
  状态机并捕获 `SIGINT`/`SIGTERM`：切换阶段被中断时会把备份库改回原名，保留已恢复的临时库并打印手工恢复命令，不会 DROP 临时库。验证业务正常后可手动 `DROP DATABASE "<db>_pre_<timestamp>"`。
- 可用 `COMPOSE_PROJECT_NAME` / `POSTGRES_DB` / `POSTGRES_USER` / `BACKUP_DIR`
  覆盖目标；恢复后执行 `pnpm check:db-catalog` 校验原生对象，再按
  **备份 → 建角色 + 默认权限 → 属主转移 → `prisma migrate deploy`（migrator）→
  重跑模板补显式表授权 → seed（migrator）→ 启动 API（app）** 的顺序收尾。
- 脚本只用于 compose 环境的整库快照；生产 PITR 仍按下方 WAL 归档流程执行。

- **每日全量备份 + WAL 归档/PITR**：全量保留周期按合规要求设定（建议 ≥ 14 天），
  WAL 归档需覆盖到最早可恢复全量之前，确保任意时间点可恢复。
- 备份文件异地/对象存储保存并加密；定期校验备份可读性与校验和。
- **每季度至少一次恢复演练**：
  1. 在隔离环境从全量 + WAL 恢复到指定时间点。
  2. 启动 API 连接恢复库，验证登录、列表分页与日志查询。
  3. 记录 RTO/RPO 实测值并更新本 runbook。
- 迁移/大批量变更前额外做一次即时全量备份或确认 PITR 位点，并记录时间戳。

## 例行检查清单

- [ ] 连接数使用率 < 80%，无 `idle in transaction` 长事务。
- [ ] 无长时间锁等待，无失败/挂起的迁移。
- [ ] autovacuum 正常运行，日志表死元组与大小可控。
- [ ] 无 `indisvalid = false` 的索引、无 `convalidated = false` 的新约束。
- [ ] 最近全量备份成功，WAL 归档无断档。
- [ ] `uniplate_app` 权限未超出 SELECT/INSERT/UPDATE/DELETE。

## 生产 compose 网络与凭据

- `docker-compose.prod.yml` 拆分为 `frontend`（web ↔ api）与 `backend`（`internal: true`，api/migrate/seed ↔ postgres/redis）；数据库与 Redis 不再与 web 同网。
- Redis 强制 `REDIS_PASSWORD`（`.env.prod` 必填），API/seed 的 `REDIS_URL` 使用 `redis://:<password>@redis:6379`；密码含特殊字符时需 percent-encode。
- Redis 密码不再通过 `--requirepass` 命令行传入（`docker inspect` 的 `Config.Cmd` / `docker ps` 可见），改由 `docker/redis-entrypoint.sh` 生成 600 权限的临时配置并以 `redis` 用户启动；排障时不要再加 `--requirepass` 参数。注意 `Config.Env` 里的 `REDIS_PASSWORD` 仍然是可见的，保护凭据仍需限制宿主机的 docker 访问权限。- api/web 以 `read_only` 运行，临时目录挂载 tmpfs，并启用 `cap_drop: [ALL]` 与 `no-new-privileges`。
- `migrate` / `seed` 同样 `read_only` + tmpfs + `cap_drop: [ALL]`；若 Prisma CLI 需要写缓存目录，请显式挂载可写卷而不是放宽只读。
- **`CORS_ORIGIN` 必须等于浏览器实际访问 web 的 scheme+host(+port)**。登录与刷新会把请求 `Origin` 与该值比对（同源也要求命中白名单或回环地址），不一致时 `POST /auth/login`、`POST /auth/refresh` 直接 403，表现为「页面能打开但登录不了」。生产环境若该值只含 `localhost`/`127.0.0.1`，API 会在启动阶段直接失败。
- Cookie 的 `Secure` 标志可通过 `COOKIE_SECURE=true/false` 显式指定；留空时按请求协议与 `NODE_ENV` 判断。

## 本地开发库漂移

- 若本地 `uniplate` 库与其它应用共用，可能出现额外表或 `_prisma_migrations`
  中存在本地缺失的迁移，`prisma migrate dev` 会提示需要 reset。
- **不要执行 `prisma migrate reset`**（会清空共用库）。使用只应用本地迁移的方式：

  ```bash
  pnpm -F @uniplate/database exec prisma migrate deploy
  ```

- `packages/database/package.json` **不再提供 `migrate:dev`**：本项目有大量
  `schema.prisma` 无法表达的原生对象（CHECK、部分唯一索引、触发器、生成列、
  trgm 表达式索引），`migrate dev` / `db push` 会把它们当作漂移删掉并生成
  迁移文件。正确做法是手写 `migration.sql` 后用 `migrate deploy` 应用，
  再用 `pnpm check:db-catalog` 校验。
- 全新环境或 CI/E2E 库仍按正常流程执行 `migrate deploy` + `seed`。

## 模糊搜索索引

用户/角色列表的模糊搜索依赖 `pg_trgm` GIN 索引。`sys_user.username` 与
`sys_role.role_key` 是 `citext` 列：citext 的 `ILIKE` 不会产生 `::text`
转换，因此**用不到**建在 `((col)::text)` 上的表达式索引（实测
`enable_seqscan=off` 仍是 `Seq Scan`），直接对 citext 建
`gin (col gin_trgm_ops)` 也不命中。

解决方式是两列各带一个 STORED 生成列（`username_search` / `role_key_search`，
值即 `(col)::text`），trgm 索引建在生成列上，应用层查询查生成列
（见 `20261112090000_citext_trgm_generated_column`）。验证命令：

```sql
SET enable_seqscan = off;
PREPARE p(text) AS SELECT user_id FROM sys_user WHERE username_search ILIKE $1;
EXPLAIN (COSTS OFF) EXECUTE p('%adm%');
-- 期望：Bitmap Index Scan on sys_user_username_trgm_idx

PREPARE q(text) AS SELECT role_id FROM sys_role WHERE role_key_search ILIKE $1;
EXPLAIN (COSTS OFF) EXECUTE q('%adm%');
-- 期望：Bitmap Index Scan on sys_role_role_key_trgm_idx
```

`pnpm check:db-catalog` 会同时校验两个生成列存在（`is_generated = 'ALWAYS'`），
避免它们被 `db push` 重建成普通列后索引仍在、值却不再跟随源列更新。

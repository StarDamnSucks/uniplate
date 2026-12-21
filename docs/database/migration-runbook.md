# 数据库迁移 Runbook

> 最后核对：2026-12-18。适用于 PostgreSQL 16 + Prisma 6。

## 1. 黄金规则

1. **生产只允许 `prisma migrate deploy`**（经 `packages/database/scripts/migrate.mjs`）。`prisma db push` 不会创建 CHECK、部分唯一索引、触发器，直接使用会破坏原生契约。
2. **没有 down migration**。回滚只能「前向修复」或「从备份恢复」；失败迁移的标准恢复流程见第 10 节。
3. 重型 DDL 必须先过 `pnpm check:migrations` 与数据体检 SQL。
4. 迁移前先备份（第 7 节）。

## 2. 环境与连接串

| 用途 | 变量 | 读取者 |
| --- | --- | --- |
| Prisma CLI / seed / 迁移 | `DATABASE_URL`（`packages/database/.env`） | `pnpm -F @uniplate/database ...` |
| API 运行时 | `DATABASE_URL`（`apps/admin-api/.env`） | admin-api |
| 生产迁移账号 | `MIGRATOR_DATABASE_URL` | prod compose 的 `migrate` 服务 |
| 生产运行账号 | `APP_DATABASE_URL` | prod compose 的 `api-blue` / `api-green` 两个槽位 |

生产环境迁移账号与运行账号必须分离；角色模板见 [`scripts/setup-db-roles.sql`](../../scripts/setup-db-roles.sql)（migrator / app / audit 只读）。密码只从环境变量读取。

## 3. 本地流程

```bash
docker compose up -d                      # PostgreSQL 16 (5432) / Redis（pgAdmin 需 --profile pgadmin 并先配置根目录 .env）
pnpm -F @uniplate/database migrate         # 唯一迁移入口
NODE_ENV=development SEED_ALLOW_DESTRUCTIVE=true pnpm -F @uniplate/database seed
```

`migrate` 实际执行 [`scripts/migrate.mjs`](../../packages/database/scripts/migrate.mjs)：

1. [`prebuild-large-table-indexes.mjs`](../../packages/database/scripts/prebuild-large-table-indexes.mjs)：读取 [`lib/prebuild-indexes.mjs`](../../packages/database/scripts/lib/prebuild-indexes.mjs) 的登记表，对「尚未应用且目标表已存在」的迁移，在事务外执行 `CREATE INDEX CONCURRENTLY IF NOT EXISTS`。发现 INVALID 索引会先并发删除再重建，并校验最终有效性。
2. `prisma migrate deploy --schema prisma/schema.prisma`（迁移内的同名 `IF NOT EXISTS` 语句变成 no-op）。

其它命令：

```bash
pnpm -F @uniplate/database migrate:prebuild   # 只预建索引
pnpm -F @uniplate/database generate           # prisma generate
pnpm -F @uniplate/database test               # seed 逻辑单测
pnpm check:migrations                        # 迁移安全性门禁
pnpm test:scripts                           # 门禁脚本自身单测
```

## 4. 新增迁移

1. 修改 `packages/database/prisma/schema.prisma`。
2. 本地生成迁移（Prisma 标准流程）：`pnpm -F @uniplate/database exec prisma migrate dev --name <语义化名称>`。
3. 手工审查生成的 `migration.sql`：
   - 大表上的索引：写成迁移内 `CREATE INDEX IF NOT EXISTS`（非并发），并在 `lib/prebuild-indexes.mjs` 登记，由 `migrate.mjs` 在事务外并发预建。
   - 新增约束：先 `NOT VALID`，校验放后续迁移或维护窗口。
   - 生成列、`SET NOT NULL`、`ALTER COLUMN TYPE`：先评估表大小与锁。
4. `pnpm check:migrations`。历史迁移在脚本白名单里；新迁移命中重型规则会直接失败。
5. 提交迁移目录，CI 会跑 `pnpm -F @uniplate/database test` 与门禁。

## 5. 迁移安全门禁（`pnpm check:migrations`）

脚本：[`scripts/check-migration-safety.mjs`](../../scripts/check-migration-safety.mjs)。对 `LARGE_TABLES` 中的表，拦截：

- `ALTER COLUMN ... TYPE`（重写全表）
- 非 `CONCURRENTLY` 的 `CREATE INDEX` / `REINDEX`
- 非 `NOT VALID` 的 `ADD CONSTRAINT`（全表校验）
- `ALTER COLUMN ... SET NOT NULL`（全表扫描）
- `ADD COLUMN ... GENERATED ... STORED`（整表回填）

另有与表大小无关的破坏性规则：`DROP TABLE`、`DROP COLUMN`、`DELETE FROM` 等。

`WAIVERS` 只允许登记「已经 applied、改文件会破坏 checksum」的历史迁移。新增迁移命中破坏性规则不能直接登记豁免，必须先按第 10.3 节准备 preflight、备份与恢复说明。

## 6. 升级前数据体检（preflight）

SQL 位于 [`packages/database/prisma/preflight/`](../../packages/database/prisma/preflight/)：

| 文件 | 用途 |
| --- | --- |
| `preflight-tree-integrity.sql` | 菜单/部门树：孤儿、环、自指、`ancestors` 不一致 |
| `preflight-data-integrity.sql` | 主外键、空值、重复键等 |
| `preflight-menu-path.sql` | 菜单 `path` 唯一化前检查 |
| `preflight-timezone.sql` | 时间列统一前检查 |
| `preflight-legacy-authz.sql` | 历史授权数据迁移前检查 |

执行方式（只读，建议在只读账号或事务内）：

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f packages/database/prisma/preflight/preflight-tree-integrity.sql
```

树完整性迁移（`20261101150000_tree_integrity_constraints`、advisory lock、statement lock、restore guard、delete guard、`lock_timeout`、菜单路径唯一）在此之后才可升级。

## 7. 备份与恢复

```bash
pnpm db:backup     # docker compose exec postgres pg_dump，默认保留 30 天
```

- 备份目录权限 700；库名做标识符白名单校验。
- 备份脚本以 `umask 077` 运行，产物默认为 600；手工导出的 dump、压缩包同样含敏感数据，落盘后请 `chmod 600`。
- 恢复前必须停 API，并二次确认目标库：

```bash
CONFIRM_RESTORE=yes RESTORE_CONFIRM_DB=uniplate pnpm db:restore backups/<dump>
```

脚本会校验 dump 完整性（容器内 `pg_restore -f /dev/null`），并在恢复后重放权限/序列。

时间点恢复（PITR，WAL 归档 + 基线备份）见 [operations-runbook.md](./operations-runbook.md) 第 5.2 节：`pnpm db:basebackup` / `pnpm db:wal:prune` / `pnpm db:pitr:restore -- --time '<时间戳>'`。误迁移后如果只做逻辑恢复，也可以从中恢复出的临时实例导出目标库再回灌。

## 8. 生产部署

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm seed
```

- `migrate` 服务执行 `node packages/database/scripts/migrate.mjs`，需要 `MIGRATOR_DATABASE_URL`。
- `api` 需要 `APP_DATABASE_URL`。
- `seed` 属于 `seed` profile，必须显式 `run --rm`；非 development/test 需 `SEED_ADMIN_PASSWORD`，且必须 `SEED_ALLOW_DESTRUCTIVE=true`（生产请先确认这是否真的是你要的）。
- Seed 使用显式主键 upsert，并同步 `sys_dept/sys_role/sys_user/sys_menu` 序列、失效菜单/权限/部门缓存。
- 大表索引删除：迁移内的 `DROP INDEX` 在部署事务中持排他锁。对 `sys_user`、日志/归档表等大表，先在维护窗口逐条手工 `DROP INDEX CONCURRENTLY`，再部署迁移（迁移内 `IF EXISTS` 随后为 no-op）。命令与注意事项见 [`packages/database/README.md`](../../packages/database/README.md#大表索引删除)。

## 9. 迁移后校验

```bash
pnpm check:db-catalog      # 原生对象（CHECK/外键/触发器/归档表列）逐项断言，需要已 migrate 的库
DATABASE_URL=...uniplate_e2e pnpm check:schema-drift   # Prisma schema 与实际库是否漂移
pnpm -F admin-api test:integration                       # Testcontainers 全量迁移 + 业务断言
```

`check:schema-drift` 建议指向专用测试库（如 `uniplate_e2e`），避免开发库里的其它项目表被当成漂移。

## 10. 失败迁移恢复与回滚

### 10.1 先判断：能否只做前向修复

| 现场 | 做法 |
| --- | --- |
| 迁移在事务中失败；`_prisma_migrations` 有 `finished_at IS NULL` 且 `rolled_back_at IS NULL`；库内无残留对象 | 走 10.2 的标准 resolve 流程 |
| 有残留：`CREATE INDEX CONCURRENTLY` 留下 INVALID 索引、迁移外手工执行的语句、部分数据已变更 | 先人工清理并核对残留，再 resolve；无法确认一致性时按 10.5 / 第 7 节恢复备份 |
| 破坏性迁移（`DROP` / `DELETE`）中途失败或误执行 | 立即停 API → 备份现状 → 从最近备份或 PITR 恢复（第 7 节）→ 前向重放迁移 |
| 已 applied 迁移的 checksum 被改过 | 不要 resolve；恢复备份，或新增一条修复迁移 |

Prisma 默认把每条迁移包在事务里：语句失败时整条迁移回滚（2026-12-18 的演练已验证 `ADD COLUMN` 不会残留）。`CREATE INDEX CONCURRENTLY`、`VACUUM` 等不能进事务的语句是例外；本仓库的大表索引由 `migrate.mjs` 在事务外预建，迁移内是 `IF NOT EXISTS` no-op。

### 10.2 标准恢复流程（P3018 → P3009）

首次失败报 `P3018`（含数据库错误）；未处理前再次 deploy 报 `P3009`。确认没有其他迁移进程在跑后：

```bash
# 0. 生产先停写/停 API，并确认有可用备份（第 7 节）

# 1. 看现状：失败行、已应用步数、数据库错误日志
pnpm -F @uniplate/database exec prisma migrate status --schema prisma/schema.prisma
psql "$DATABASE_URL" -c "
  select migration_name, started_at, finished_at, rolled_back_at,
         applied_steps_count, logs
  from _prisma_migrations
  where finished_at is null
  order by started_at desc;"

# 2. 修根因：改 migration.sql（或撤回 schema 变更），先在一次性临时库跑通

# 3. 只在确认没有部分写入后，把失败行标记为 rolled back
pnpm -F @uniplate/database exec prisma migrate resolve --rolled-back <migration_name>

# 4. 重新部署（生产经 migrate.mjs，不要直接 prisma migrate deploy）
pnpm -F @uniplate/database migrate

# 5. 校验
pnpm -F @uniplate/database exec prisma migrate status
pnpm check:db-catalog      # 有已 migrate 的库时
```

- 生产环境的 `DATABASE_URL` 换成 `MIGRATOR_DATABASE_URL`（迁移账号）。
- `migrate resolve --applied` 只用于「SQL 已手工执行完并逐项核对过」的场景；它会写入一条成功记录，把真实状态掩盖掉，不要拿它绕过失败。
- resolve 后再 deploy，同一迁移会留下两条记录：旧的 `rolled_back_at` 有值、`finished_at` 为空，新的已成功。这是正常的，`migrate status` 不会报错。
- 失败行里的 `logs` 是当时的数据库错误；修复后仍失败就重复本流程，不要连续 resolve 而不看错误。

### 10.3 破坏性迁移的额外要求

含 `DROP TABLE` / `DROP COLUMN` / `DELETE FROM`（或任何不可逆数据变更）的迁移，PR 必须同时提供：

- **preflight**：相关 `packages/database/prisma/preflight/*.sql` 的执行结果（或说明为何不适用）。
- **备份**：部署前的备份产物（路径 + 时间）或 PITR 基线/时间点；生产按第 7 节。
- **恢复步骤**：失败或误执行时怎么退回。能给出恢复 SQL 的尽量给 SQL，否则写清恢复路径（逻辑恢复 / PITR）。

PR 描述模板：

```markdown
### 迁移恢复说明
- preflight：<SQL 文件 + 结果摘要>
- 备份：<dump 路径 / PITR 时间点>
- 恢复步骤：<恢复 SQL 或 db:restore / db:pitr:restore 命令>
- 不可逆操作：<DROP/DELETE 的对象与预计影响行数>
```

### 10.4 演练记录

2026-12-18，本地开发库（PostgreSQL 16 容器，Prisma 6.19.3）：

1. 新建一次性库 `uniplate_migration_drill`，应用全部迁移。
2. 追加演练迁移 `20261218230000_drill_failed_migration`（`ALTER TABLE sys_dept ADD COLUMN drill_marker TEXT;` + `SELECT 1 / 0;`）：deploy 以 `P3018`（`22012 division by zero`）失败；`_prisma_migrations` 留下 `finished_at` / `rolled_back_at` 均为空的行，`drill_marker` 列不存在（事务整体回滚）。
3. 再次 deploy 复现 `P3009`。
4. `migrate resolve --rolled-back` → 修正迁移 SQL → 重新 deploy 成功；`migrate status` 为 `Database schema is up to date!`。
5. 结论：事务内失败的迁移可以安全走 resolve；resolve 后同一迁移保留一条 rolled-back 历史行和一条 applied 行。演练库已删除。

本地开发库 `_prisma_migrations` 里 `20261213100000_sys_user_email_trgm_index` 的 rolled-back 历史行就是一次真实 resolve 的痕迹，保留即可，不要手工删除。

### 10.5 回滚策略速查

| 场景 | 做法 |
| --- | --- |
| 迁移刚部署、业务未写入 | 从备份恢复（第 7 节） |
| 已产生数据 | 写前向修复迁移，禁止删列/删表式回滚 |
| 数据损坏 | 停 API → 备份现状 → 恢复最近备份 → 前向重放迁移 |

## 11. 常见故障

- **迁移超时 / 锁等待**：检查是否有长事务；树相关操作受 `lock_timeout` 保护。
- **`P3009` 失败的迁移**：按第 10.2 节处理（先看 `_prisma_migrations.logs` 与残留，再 resolve；有部分写入时走人工修复或恢复备份）。
- **INVALID 索引**：`prebuild-large-table-indexes.mjs` 会自动处理；手工场景用 `DROP INDEX CONCURRENTLY` 后重建。
- **序列落后于最大 ID**：seed 会同步；手工修复用 `setval(pg_get_serial_sequence(...), max(id))`。

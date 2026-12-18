# @uniplate/database

Uniplate Admin 的数据库契约包：Prisma schema、SQL 迁移、seed，以及原生数据库对象的校验清单。

## schema 与迁移的分工

`prisma/schema.prisma` 只描述 **Prisma 能表达**的对象。下面这些对象不在 schema 里，只能由
`prisma/migrations/**/migration.sql` 手写维护：

| 对象 | 本仓库示例 | 为什么 schema 表达不了 |
| --- | --- | --- |
| CHECK 约束 | `sys_user_username_not_blank_check`、`sys_dept_parent_not_self_check`、各状态/枚举范围 | Prisma schema 没有 CHECK 语法 |
| 部分唯一索引 / 部分索引 | `sys_user_username_active_key`、`sys_dept_parent_name_unique`（均带 `WHERE deleted_at IS NULL`） | 不支持部分索引 |
| 触发器与触发器函数 | 树完整性（父存在、无环、advisory lock）、软删除/物理删除子节点守卫 | schema 没有触发器 |
| 生成列 | `sys_user.username_search`、`sys_role.role_key_search` | 只能用 `dbgenerated()` 占位，定义在迁移里 |
| 特殊类型 / 操作符类 | `citext`、`pg_trgm` GIN 索引 | 需要 `CREATE EXTENSION` 与 `raw()` 片段 |
| 归档表与后续列 | `sys_operation_log_archive`、`sys_login_info_archive`、`archived_at`、`sys_role.is_system` | 由迁移增量创建 |

因此：

- **不要用 `prisma db push` 同步数据库**：它不会创建 CHECK、部分唯一索引、触发器或生成列。
  正式环境只允许 `prisma migrate deploy`。
- 改 schema 时同时检查是否需要新迁移；重型 DDL（大表改类型、非并发索引、非
  `NOT VALID` 约束等）会被 `pnpm check:migrations` 拦截。
- 原生对象的真源是 `contract/native-objects.json`（88 项，含每项用于校验的 SQL）。
  新增/删除原生对象时同步更新该文件，否则 `check:db-catalog` 会失败。

## 常用命令

在仓库根目录执行（需要 `packages/database/.env` 或显式 `DATABASE_URL`）：

```bash
docker compose up -d
pnpm -F @uniplate/database migrate        # prisma migrate deploy
NODE_ENV=development SEED_ALLOW_DESTRUCTIVE=true pnpm -F @uniplate/database seed

pnpm check:db-catalog                    # 原生对象契约（需已 migrate 的库）
DATABASE_URL=...uniplate_e2e pnpm check:schema-drift  # schema 与库结构漂移
pnpm check:migrations                    # 迁移重型 DDL 门禁（不需要数据库）
DATABASE_URL=... pnpm audit:indexes       # 索引使用审计（pg_stat_user_indexes，可加 --trgm）
pnpm -F @uniplate/database test           # seed 等单测
```

CI 的 `unit` 作业会启动 PostgreSQL service，执行 migrate 后运行 `check:db-catalog`，
所以「原生对象只写在迁移里、schema 里看不到」不会在评审时被漏掉。

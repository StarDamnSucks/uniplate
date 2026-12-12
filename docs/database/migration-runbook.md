# 数据库迁移 Runbook

适用于 `packages/database/prisma/migrations` 下的生产迁移，重点覆盖
`20261031150000_data_integrity_citext_and_system_flags`（下称 A 批）、树结构完整性
迁移（`20261101150000_tree_integrity_constraints`、
`20261101170000_tree_advisory_lock`）及后续索引类迁移。

> 历史说明：`sys_config`、`sys_notice` 已在 `20261105210000_drop_config_notice_modules`
> 迁移中删除。本文涉及这两张表的段落仅作为历史迁移记录，不再适用于当前结构。

## 升级前

1. **确认备份与 PITR 可用**
   - 确认最近一次全量备份完成且可读，WAL 归档/PITR 延迟在可接受范围内。
   - 记录当前数据库大小与连接数，便于迁移后对比。
2. **执行数据体检**
   ```bash
   psql "$DATABASE_URL" -f docs/database/preflight-data-integrity.sql
   psql "$DATABASE_URL" -f docs/database/preflight-tree-integrity.sql
   # 强制步骤：硬编码 menu_id 的历史迁移 / 菜单 path 唯一索引都依赖这份结果
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/database/preflight-menu-path.sql
   # 旧库（sys_user.role_id 列仍存在，或从未跑过本条）必须执行，见下方说明
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/database/preflight-legacy-authz.sql
   ```
   **菜单基线预检是强制步骤**：`20260703212000_fix_menu_paths` 按种子基线
   `menu_id` 硬编码写 `path`，`20261108140000_menu_path_unique` 随后要建
   `sys_menu_path_active_key` 部分唯一索引。非标准库若存在重复 path 或危险协议，
   升级会停在这条迁移上。`preflight-menu-path.sql` 的每一节都必须为 0 行。

   **旧库角色关联恢复的前提**：`20260626000000_backfill_legacy_authz` 只在
   `sys_user.role_id` 列仍存在时能自动回填；该列已被历史迁移
   （`20260627152723`）删除的库，标准升级是 **no-op**，唯一可靠的
   `sys_user_role` 快照来源是升级前手工执行 `preflight-legacy-authz.sql`
   （`20260626000000` 只快照 `dept_id_set`，从不写 `sys_user_role` 快照）。
   因此对「已越过历史 DROP」的库，这一步不是可选而是必须：
   - 先确认 `SELECT to_regclass('migration_legacy_backup.sys_user_role')` 非空；
   - 迁移末尾的 `20261110100000_legacy_authz_audit` 会把「活跃用户零角色」写进
     `migrate deploy` 输出；`20261112091000_legacy_authz_audit_strict` 提供阻断开关，
     推荐在生产先开启（宁可停下来人工核对）：
     ```sql
     -- env 变量传不进 PG 会话，开关用自定义 GUC（角色级持久、对之后新建会话生效）
     ALTER ROLE uniplate_migrator SET uniplate.legacy_authz_strict = '1';
     -- 核对完成后恢复
     ALTER ROLE uniplate_migrator RESET uniplate.legacy_authz_strict;
     ```
   - 单个用户无角色是 API 允许的合法状态，严格模式会一并拦下；出现告警/阻断时
     先与备份比对 `sys_user_role`，确认是历史丢失还是本来就没有。

   `preflight-data-integrity.sql` 第 1、2 节期望 0 行；出现非 0 行必须先人工修复
   （大小写重复、空白串、超长值），否则 `ALTER COLUMN ... TYPE citext` 或
   `VALIDATE CONSTRAINT` 会失败。第 3 节是扩展可用性与权限检查，按各查询的注释判断结果。
   该脚本同时覆盖 `20261030150000_normalize_columns_and_constraints` 的范围类
   CHECK（`data_scope BETWEEN 1 AND 5`、`status IN (0,1)`、`menu_type IN (0,1,2)` 等），
   这些约束不是 `NOT VALID`，历史脏数据会让整条迁移回滚。
   `preflight-tree-integrity.sql` 覆盖 `sys_dept` / `sys_menu` 的自指、孤儿父节点、
   环以及“软删除父节点下仍有活跃子节点”四类问题，四节均期望 0 行；有结果时必须先
   修复。树触发器只约束之后的写入，不会回溯修复历史数据；软删除守卫上线后，
   第 4 节中的父节点将无法再通过业务接口删除。
3. **确认 citext 扩展可用**
   - 服务端需安装 `postgresql-contrib`；普通账号需数据库 `CREATE` 权限或由 DBA 预装。
   - 预检脚本第 3 节会输出 `pg_available_extensions` 与当前用户权限。
4. **设置超时，避免长时间持锁**

   ```sql
   SET lock_timeout = '5s';
   SET statement_timeout = '60s';
   ```

   Prisma CLI 不会自动应用上述设置；对生产库建议在独立会话中手工执行迁移，
   或以 DBA 身份在 `psql` 中逐条执行并保持相同超时。`migrate deploy` 场景可在
   数据库/角色级别设置 `ALTER ROLE uniplate_migrator SET lock_timeout = '5s';`。

   **确认迁移实际连接的角色**：生产 `docker-compose.prod.yml` 已强制要求
   `MIGRATOR_DATABASE_URL` 与 `APP_DATABASE_URL`，缺少任一变量时 compose 直接
   启动失败。`migrate` 使用 `MIGRATOR_DATABASE_URL`（指向 `uniplate_migrator`），
   API 使用 `APP_DATABASE_URL`（指向 `uniplate_app`），两者都不再回退到
   `POSTGRES_USER`。请对 `uniplate_migrator` 执行 `ALTER ROLE` 设置超时。

   **不要把 API 连接串改成 migrator 账号**：API 会继承 role 级
   `statement_timeout` / `lock_timeout`，同时破坏最小权限与迁移/运行账号隔离。

   **长 DDL 例外**：role 级 `statement_timeout = '60s'` 会让 A 批的 `varchar -> citext`
   大表重写、大表 `CREATE INDEX CONCURRENTLY`、大表 `VALIDATE CONSTRAINT` 在超时后
   中止。维护窗口前先保存当前配置并确认恢复目标：

   ```sql
   SELECT rolconfig FROM pg_roles WHERE rolname = 'uniplate_migrator';
   ```

   进入维护窗口后临时放宽，迁移完成立即**显式**恢复为 60s（不要用 `RESET`，
   `RESET` 会回落到实例默认值，不一定是 60s）：

   ```sql
   -- 维护窗口内执行，仅对之后新建的会话生效；已有会话需单独 SET
   ALTER ROLE uniplate_migrator SET statement_timeout = 0;
   -- 执行 migrate deploy 或手工迁移
   ALTER ROLE uniplate_migrator SET statement_timeout = '60s';
   ```

   `lock_timeout` 仍保持 5s，避免迁移无限期卡在锁队列中。

5. **选择维护窗口**：A 批包含表重写与索引重建，需按业务低峰安排；是否需要停机
   由第 2 步预检第 4 节的 `verdict` 列决定（`needs_maintenance_window` 即必须停机）。

## 大表迁移持锁清单

以下迁移包含大表重写或非并发索引，生产执行必须在维护窗口内，并预留回滚时间：

- `20261030160000_timestamps_and_log_indexes`：日志表 `ALTER COLUMN TYPE`（整表重写）、`UPDATE` 回填、`SET NOT NULL` 与非并发 `CREATE INDEX`（GIN/复合索引）。该迁移在 Prisma 事务内执行，无法使用 `CONCURRENTLY`，发布期会长时间持有排他锁。
- `20261030150000_normalize_columns_and_constraints`：`ADD CONSTRAINT ... CHECK` 会全表扫描并持锁；历史迁移已应用，不能修改文件，后续同类约束应按「大表索引」一节的 `NOT VALID` + 单独 `VALIDATE CONSTRAINT` 流程执行。
- `20261030180000_align_log_and_dept_fields`：日志表 `SET NOT NULL`，随 `20261030160000` 的窗口一并执行。
- `20261031160000_review_remediation_indexes`：补齐索引；大表上仍会持写锁。
- `20261031150000_data_integrity_citext_and_system_flags`：`varchar -> citext` 表重写与 `VALIDATE CONSTRAINT`。
- `20261112090000_citext_trgm_generated_column`：`ADD COLUMN ... GENERATED ALWAYS AS (...) STORED` 会**重写整张表**（生成列必须回填 `sys_user` / `sys_role` 全表），同时重建两个 trgm GIN 索引。日志/用户表体量较大时同样需要维护窗口；`sys_user` 越大，`ACCESS EXCLUSIVE` 持锁越久。

**是否需要窗口由数据量决定，不要凭印象**：升级前跑
`docs/database/preflight-data-integrity.sql` 第 4 节，`verdict` 列为
`needs_maintenance_window` 的表对应的迁移就必须安排停机窗口。阈值（日志表
500 万行 / 5 GB、`sys_user`·`sys_role` 20 万行 / 1 GB）是下限经验值，
接近阈值时也应选低峰执行。

**新迁移的自动门禁**：`pnpm check:migrations`（`scripts/check-migration-safety.mjs`）；原生对象契约用 `pnpm check:db-catalog`；schema 漂移用 `pnpm check:schema-drift`（需 live DB，建议 `DATABASE_URL` 指向 `uniplate_e2e` 等已 migrate 的测试库）。
扫描全部 `migration.sql`，发现**大表**上的 `ALTER COLUMN ... TYPE`、
非 `CONCURRENTLY` 的 `CREATE INDEX`、非 `NOT VALID` 的 `ADD CONSTRAINT`、
`SET NOT NULL`、`GENERATED ... STORED` 生成列时直接失败；历史已 applied 的
迁移按规则登记在白名单里，清单本身也在该脚本内。新增迁移要么按「大表索引」
改造，要么先登记进本节再按规则豁免。

脚本自身有单测（`pnpm test:scripts`），覆盖表名解析（含 `public.` / `"public"."t"` /
`ONLY` / `IF EXISTS` 等写法）、豁免按规则精确匹配、注释与 `$$` 函数体不误报，
并断言脚本内的 `LARGE_TABLES` 与 `preflight-data-integrity.sql` 第 4 节的目标表
双向一致（少一张表就意味着「预检要求停机、门禁却放行」）。手写迁移用了
schema 限定或 `ALTER TABLE IF EXISTS` 时，若门禁突然不再报错，先跑这组单测
确认不是解析回退。新增受保护的大表时，两处清单必须同时改。

执行前按「升级前」第 4 步临时放宽 `statement_timeout`，并确认 API 写入已停止或处于低峰；迁移后检查 `pg_stat_activity` 无残留锁等待。上表除 `20261112090000` 外均为已 applied 的历史迁移，**不要修改历史 `migration.sql` 文件**（会导致 Prisma checksum 不一致）；需要优化时按「大表索引」流程在维护窗口预先建索引/加 `NOT VALID` 约束，并新增一条只做校验的迁移。

## 历史迁移的兼容性注意事项

- `20260703212000_fix_menu_paths` 按种子基线 `menu_id` 硬编码更新 `path`。非标准库（曾人工调整菜单主键）会被改错行，甚至让后续 `sys_menu_path_active_key` 部分唯一索引迁移失败。
  - 升级前必须执行 `docs/database/preflight-menu-path.sql`，确认活跃菜单的 `path` 无重复、且不存在 `javascript:`/`data:`/`vbscript:` 等危险协议。
  - 若菜单主键与种子不一致，先按 `permission`/`path` 核对并手工修正，再执行 `prisma migrate deploy`；不要依赖硬编码 `menu_id` 自动修复。
- `20261105210000_drop_config_notice_modules` 只删除命中 `path`/`permission` 的菜单行。自定义库若在这些节点下挂了子菜单，后续 `20261110110000_clean_orphan_menus` 会递归删除孤儿子树并清理角色关联；升级前建议先备份 `sys_menu`/`sys_role_menu`，确认没有需要保留的自定义子菜单。
  - **孤儿子树内成环会永久阻塞升级**：该迁移按「从叶子往根」逐层 `DELETE`，而 `20261107120000_tree_delete_guard` 的 `BEFORE DELETE` 守卫在仍有子节点时直接 `RAISE EXCEPTION`。一旦孤儿子树里存在环（如 `A.parent=B`、`B.parent=A`，且二者都挂在某个孤儿根下），递归收集到的是同一个 `MAX(depth)`，删除最深一层时守卫拒绝，`migrate deploy` 停在该迁移且可重复失败。
  - 升级前用 `preflight-tree-integrity.sql` 的环检测节确认 `sys_menu` 无环（期望 0 行）；若已有环，先人工打断（把环上某个节点的 `parent_id` 改为 `0` 或改挂到有效父节点）再执行迁移。断环后孤儿子树即可被正常清理。

## 大表索引

- `CREATE INDEX CONCURRENTLY` **不能在事务块内执行**，而 Prisma migration 默认把
  整个 `migration.sql` 包在事务中，因此不能把 `CONCURRENTLY` 直接写进迁移文件。
- 大表 `CREATE INDEX CONCURRENTLY` 与 `VALIDATE CONSTRAINT` 同样可能超过 60s：
  需在事务外单独会话按「升级前」第 4 步临时 `SET statement_timeout = 0`，
  完成后显式恢复为 `'60s'`（不要 `RESET`）。
- 大表标准流程：
  1. 在事务外手工建索引（可重复执行）：
     ```sql
     CREATE INDEX CONCURRENTLY IF NOT EXISTS "idx_name" ON "table" (...);
     ```
  2. 检查索引状态，失败会留下 `indisvalid = false` 的无效索引：
     ```sql
     SELECT indexrelid::regclass AS index_name, indisvalid
     FROM pg_index
     WHERE indexrelid = to_regclass('public.idx_name');
     ```
     `to_regclass` 在索引不存在时返回 NULL 而不是报错；查询返回 0 行表示索引尚未
     创建，应重新执行 `CREATE INDEX CONCURRENTLY`。无效索引先
     `DROP INDEX CONCURRENTLY` 再重建。
  3. 提交对应的 `IF NOT EXISTS` 迁移并执行 `pnpm -F @uniplate/database migrate:deploy`；
     迁移在事务内检测到索引已存在会直接跳过，避免重复构建。
- 约束使用 `NOT VALID` 添加，避免全表扫描持锁；择机单独验证：
  ```sql
  ALTER TABLE "sys_user"
    ADD CONSTRAINT "sys_user_username_not_blank_check"
    CHECK (char_length(btrim("username"::text)) BETWEEN 1 AND 64) NOT VALID;

  ALTER TABLE "sys_user"
    VALIDATE CONSTRAINT "sys_user_username_not_blank_check";
  ```
  `VALIDATE CONSTRAINT` 只持 `SHARE UPDATE EXCLUSIVE` 锁，可与读写并行。
  注意：A 批当前在事务内直接 `ADD CONSTRAINT ... CHECK (...)` 后立即
  `VALIDATE CONSTRAINT`；数据量大时应按上述方式拆到事务外执行。
- 删除索引优先使用 `DROP INDEX CONCURRENTLY IF EXISTS`，避免阻塞写入。

## 手工执行迁移

DBA 可以在维护窗口内绕过 `migrate deploy` 手工执行大表迁移（例如提前建索引、
分批改类型），但数据库状态与迁移记录必须保持一致：

- **手工执行的是尚未记录的新迁移**：只有完整执行了迁移文件的全部 SQL 并验证后，
  才登记为已应用，否则下一次 `migrate deploy` 会重复执行；仅预建索引（未执行迁移
  文件其余语句）时不要 `resolve --applied`，应留给 `migrate deploy` 正常执行：
  ```bash
  pnpm -F @uniplate/database exec prisma migrate resolve --applied <migration_name>
  ```
- **已经 applied 的迁移（含 A 批）**：不要重复手工执行，也不要对其执行
  `resolve`；需要撤销时按「A 批回滚」处理。
- 不要直接 `UPDATE _prisma_migrations`，也不要手工插入/删除迁移记录；状态变更
  只通过 `prisma migrate resolve` 完成。

## 类型变更

- `varchar -> citext` 会**重写整张表并重建全部索引**，期间持有 `ACCESS EXCLUSIVE` 锁，
  必须安排维护窗口；A 批涉及 `sys_user.username`、`sys_role.role_key`、
  `sys_config.config_key`。
- 迁移前必须确认无大小写重复数据（预检脚本第 1 节），因为 citext 唯一索引按
  `lower()` 语义比较；仅大小写不同的两行会导致建索引失败。
- 迁移会执行 `CREATE EXTENSION IF NOT EXISTS citext`；无权限时应先由 DBA 安装。
- 大表重写会超过默认的 `statement_timeout`；维护窗口内按「升级前」第 4 步临时
  `ALTER ROLE uniplate_migrator SET statement_timeout = 0`，完成后显式
  `ALTER ROLE uniplate_migrator SET statement_timeout = '60s'` 恢复（不要 `RESET`）。
- `ALTER COLUMN ... TYPE` 会自动重建该列上的索引（包括部分唯一索引），不需要手工
  重建；回滚后检查 `indisvalid` 即可，缺失或无效时再按迁移定义补齐。
- 迁移后原有 `varchar` 上的部分唯一索引（仅未删除记录）会按 citext 语义重建，
  查询侧无需改写 `lower()`，但应用层不得再依赖大小写敏感比较。
- 回滚到 varchar 同样是表重写 + 索引重建，成本与升级相当，需同等维护窗口。

## A 批回滚

**原则**：Prisma 不提供自动 down migration，首选“前滚修复”——新增一条迁移反向
修正。紧急回滚只适用于应用版本同步回退，并且必须成对执行；否则新代码仍在访问
`is_system`，或仍按 citext 大小写不敏感语义比较，会出现列不存在或行为变化。

1. **先回退应用**
   - 停止或回退 API/Web 到不依赖 `sys_role.is_system`、且按大小写敏感语义比较
     `username` / `role_key` / `config_key` 的版本。
   - 确认没有新版本实例继续写入；应用未回退前不要执行结构回滚。
2. **维护窗口内执行结构回滚**（先确认备份/PITR 位点）
   - 回滚同样是表重写 + 索引重建，执行前按「升级前」第 4 步临时放宽
     `statement_timeout`，完成后显式恢复为 `'60s'`。
   - 转回 `varchar(N)` 前检查原始长度（`varchar(N)` 按含首尾空格的实际长度限制，
     不会自动 trim；超长会直接失败）：
     ```sql
     -- 均期望 0 行；有结果先清理或截断，再执行 ALTER COLUMN
     SELECT user_id, char_length(username::text) AS len
     FROM sys_user WHERE char_length(username::text) > 64;

     SELECT role_id, char_length(role_key::text) AS len
     FROM sys_role WHERE char_length(role_key::text) > 128;

     SELECT config_id, char_length(config_key::text) AS len
     FROM sys_config WHERE char_length(config_key::text) > 128;
     ```
   - 在单个事务中完成类型转换与删除：
     ```sql
     BEGIN;
     ALTER TABLE "sys_user"
       ALTER COLUMN "username" TYPE varchar(64) USING "username"::text;
     ALTER TABLE "sys_role"
       ALTER COLUMN "role_key" TYPE varchar(128) USING "role_key"::text;
     ALTER TABLE "sys_config"
       ALTER COLUMN "config_key" TYPE varchar(128) USING "config_key"::text;

     ALTER TABLE "sys_role" DROP COLUMN IF EXISTS "is_system";

     ALTER TABLE "sys_user"   DROP CONSTRAINT IF EXISTS "sys_user_username_not_blank_check";
     ALTER TABLE "sys_user"   DROP CONSTRAINT IF EXISTS "sys_user_nickname_not_blank_check";
     ALTER TABLE "sys_role"   DROP CONSTRAINT IF EXISTS "sys_role_role_key_not_blank_check";
     ALTER TABLE "sys_role"   DROP CONSTRAINT IF EXISTS "sys_role_role_name_not_blank_check";
     ALTER TABLE "sys_config" DROP CONSTRAINT IF EXISTS "sys_config_config_key_not_blank_check";
     ALTER TABLE "sys_dept"   DROP CONSTRAINT IF EXISTS "sys_dept_dept_name_not_blank_check";
     ALTER TABLE "sys_menu"   DROP CONSTRAINT IF EXISTS "sys_menu_menu_name_not_blank_check";
     ALTER TABLE "sys_notice" DROP CONSTRAINT IF EXISTS "sys_notice_notice_title_not_blank_check";
     COMMIT;
     ```
   - `ALTER COLUMN ... TYPE` 会自动重建该列上的索引（含部分唯一索引），通常无需
     手工重建；提交后检查索引有效性：
     ```sql
     SELECT c.relname AS index_name, i.indisvalid
     FROM pg_index i
     JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relnamespace = 'public'::regnamespace
       AND c.relname IN (
         'sys_user_username_active_key',
         'sys_role_role_key_active_key',
         'sys_config_config_key_active_key'
       );
     ```
     唯一索引定义以 `20261024130000_soft_delete_partial_unique_indexes` 为准
     （`UNIQUE ... WHERE "deleted_at" IS NULL`）；该迁移当时列名是 `"configKey"`，
     后续迁移才重命名为 `config_key`，不要只依赖 `schema.prisma` 中的注释。索引缺失
     时在事务外重建；`indisvalid = false` 时先 `DROP INDEX CONCURRENTLY` 再重建：
     ```sql
     CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_user_username_active_key"
       ON "sys_user"("username") WHERE "deleted_at" IS NULL;
     CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_role_role_key_active_key"
       ON "sys_role"("role_key") WHERE "deleted_at" IS NULL;
     CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "sys_config_config_key_active_key"
       ON "sys_config"("config_key") WHERE "deleted_at" IS NULL;
     ```
3. **恢复被删除的日志单列索引（事务外，仅应急）**
   这些索引后来被 `20261031120000_optimize_log_indexes_and_pagination` 与
   `20261031160000_review_remediation_indexes` 删除或被复合索引替代；恢复它们
   只是短期兜底。这两个迁移已经 applied，`migrate deploy` 不会再次执行其
   `DROP INDEX`，因此恢复的索引不会被自动删除；稳定期后需手工
   `DROP INDEX CONCURRENTLY IF EXISTS` 或新增迁移清理，不要视为长期状态。
   大表必须使用 `CREATE INDEX CONCURRENTLY`（不能在事务块内执行）：
   ```sql
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_operation_time_idx"
     ON "sys_operation_log"("operation_time");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_username_idx"
     ON "sys_operation_log"("username");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_status_idx"
     ON "sys_operation_log"("status");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_business_type_idx"
     ON "sys_operation_log"("business_type");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_request_module_idx"
     ON "sys_operation_log"("request_module");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_operation_log_operator_ip_idx"
     ON "sys_operation_log"("operator_ip");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_login_time_idx"
     ON "sys_login_info"("login_time");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_username_idx"
     ON "sys_login_info"("username");
   CREATE INDEX CONCURRENTLY IF NOT EXISTS "sys_login_info_status_idx"
     ON "sys_login_info"("status");
   ```
   失败留下 `indisvalid = false` 时，先 `DROP INDEX CONCURRENTLY` 再重试。
4. **迁移记录处理**
   - **不要**修改 `_prisma_migrations`，也**不要**对已成功应用的 A 批执行
     `prisma migrate resolve --rolled-back`；该命令只适用于失败/中断的迁移，
     对成功迁移使用会导致记录与实际 schema 不一致，`migrate deploy` 还可能重放。
   - 保持 A 批记录为 applied，避免下一次 `migrate deploy` 把 A 批正向迁移当作未应用
     而重放。注意：手工回滚后 `prisma migrate status` 仍显示 A 批为 applied，该状态
     不能作为 schema 一致性依据，需按上面的 catalog 查询核对实际结构。
   - 若必须把反向 SQL 纳入版本化，新增一条反向迁移（新文件、新名称），在部署该
     迁移前手工执行并用 `prisma migrate resolve --applied <反向迁移名>` 记录，或
     直接由 `migrate deploy` 执行；不要删除/篡改 A 批历史记录。
   - 回滚只适用于应用版本同步回退；否则会出现列不存在或大小写语义变化。

### A 批回滚后再升级

手工回滚后 A 批仍在 `_prisma_migrations` 中标记为 applied，`migrate deploy` **不会**
重放 A 批。恢复新版本前必须先补齐结构，否则新代码会因缺列或类型不符直接报错：

1. 手工重新执行 A 批 `migration.sql` 的全部 SQL（citext 类型、`is_system` 列、8 个
   CHECK 约束），或新增一条 forward migration 把这些结构补回，再按正常流程
   `migrate deploy`。
2. 部署前用 catalog 查询确认（不要只依赖 `prisma migrate status`，它只反映迁移
   记录，不校验实际 schema）：
   ```sql
   -- 三列均应为 citext（udt_name = 'citext'）
   SELECT table_name, column_name, udt_name
   FROM information_schema.columns
   WHERE (table_name, column_name) IN (
     ('sys_user', 'username'),
     ('sys_role', 'role_key'),
     ('sys_config', 'config_key')
   );

   -- 应返回 1 行
   SELECT column_name, data_type
   FROM information_schema.columns
   WHERE table_name = 'sys_role' AND column_name = 'is_system';

   -- 应为 8 行且 convalidated = true
   SELECT conname, convalidated
   FROM pg_constraint
   WHERE conname ~ 'not_blank_check$'
   ORDER BY conname;
   ```
3. 上述任一结果不符时继续补齐结构，确认全部通过后再发布新版本应用。

## 部署顺序

1. **预检与备份**：执行上文「升级前」全部检查，确认 PITR 可恢复。
2. **执行迁移**：
   ```bash
   pnpm -F @uniplate/database migrate:deploy
   ```
   生产 compose 由 `migrate` 服务在 API 启动前执行同一命令；该服务的
   `DATABASE_URL` 强制来自 `MIGRATOR_DATABASE_URL`（必填，指向
   `uniplate_migrator`），缺少变量时 compose 直接拒绝启动；
   如需手工控制超时，先停 API 写入，再以 DBA 会话执行。不要通过修改全局
   `POSTGRES_USER` 切换迁移身份。
3. **验证迁移与 catalog**：
   ```bash
   pnpm -F @uniplate/database exec prisma migrate status
   ```
   ```sql
   -- 迁移状态：应无 failed / pending
   SELECT migration_name, finished_at, rolled_back_at, logs
   FROM _prisma_migrations
   ORDER BY started_at DESC
   LIMIT 10;

   -- citext 类型
   SELECT table_name, column_name, data_type, udt_name
   FROM information_schema.columns
   WHERE (table_name, column_name) IN (
     ('sys_user', 'username'),
     ('sys_role', 'role_key'),
     ('sys_config', 'config_key')
   );

   -- 检查约束与系统标记（`_` 是 LIKE 通配符，这里用正则匹配字面量）
   SELECT conname, convalidated
   FROM pg_constraint
   WHERE conname ~ 'not_blank_check$'
   ORDER BY conname;

   SELECT column_name, data_type
   FROM information_schema.columns
   WHERE table_name = 'sys_role' AND column_name = 'is_system';

   -- 无效索引（应为 0 行）
   SELECT c.relname AS index_name
   FROM pg_index i
   JOIN pg_class c ON c.oid = i.indexrelid
   WHERE NOT i.indisvalid;
   ```
4. **发布应用**：确认迁移完成后启动/滚动更新 API；应用启动不执行 DDL。
5. **观察**：检查 API `/health`、错误日志、慢查询与锁等待，确认无 5xx 峰值后结束窗口。

## 常见故障

| 现象                                      | 处理                                                                                                                                                       |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ALTER COLUMN TYPE` 超时/锁等待           | 确认 `lock_timeout` 生效，回滚事务，改在维护窗口重试                                                                                                       |
| citext 唯一索引创建失败                   | 运行预检第 1 节，合并/删除仅大小写不同的重复行后重跑                                                                                                       |
| `VALIDATE CONSTRAINT` 失败                | 运行预检第 2 节定位空白/超长行，修复后重新验证                                                                                                             |
| `migrate deploy` 报 P3009（存在失败迁移） | 先修复数据与 SQL；确认放弃该次失败记录时用 `prisma migrate resolve --rolled-back`（仅适用于失败迁移，不适用于已成功迁移），禁止直接改 `_prisma_migrations` |
| 留下无效索引                              | `DROP INDEX CONCURRENTLY` 后按「大表索引」流程重建                                                                                                         |

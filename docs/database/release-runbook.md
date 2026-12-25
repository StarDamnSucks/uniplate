# 发布与回滚 Runbook

> 最后核对：2026-12-21。适用于 `docker-compose.prod.yml` 单机 Docker 部署（staging 复用同一 compose，见 [staging-runbook.md](./staging-runbook.md)）。
> 关联：[operations-runbook.md](./operations-runbook.md)（运维/备份/PITR）、[migration-runbook.md](./migration-runbook.md)（迁移安全与失败恢复）。

## 1. 原则与约定

- **不引入完整 CD**：发布 = 在发布机拉取已验证提交 → 用显式 `IMAGE_TAG` 构建镜像 → 跑迁移 → 切换容器 → 验证；回滚 = 切回上一版 `IMAGE_TAG`，必要时恢复数据库。
- **迁移单向**：`prisma migrate deploy` 没有 down migration。镜像回滚不会撤销已应用的迁移；是否/如何恢复数据库按第 5 节决策树，不可逆变更优先「前向修复」（第 6 节）。
- **镜像 tag**：`api` / `web` / `migrate` / `seed` 四个本地镜像共用同一个 `IMAGE_TAG`（compose 变量 `IMAGE_TAG`，未设置或留空回退 `latest`）：
  - `uniplate-admin-api:${IMAGE_TAG}`
  - `uniplate-admin-api-migrate:${IMAGE_TAG}`
  - `uniplate-admin-api-seed:${IMAGE_TAG}`
  - `uniplate-admin-web:${IMAGE_TAG}`
- **发布 tag**：从干净工作树取提交短 SHA，推荐 12 位：`IMAGE_TAG=$(git rev-parse --short=12 HEAD)`（7–40 位小写十六进制）。staging 与生产共用 Docker daemon 时用 `<YYYYMMDD>-<短 SHA>` 区分（两者都算发布 tag）。
- **镜像保留**：每个镜像仓库保留最近 **3** 个发布 tag（当前版 + 最近两版可回滚），可用 `--keep N` 或 `IMAGE_RETENTION_KEEP` 调整。`latest`、`smoke`、`*-verify` 等临时 tag 不参与自动清理；被任何容器引用的镜像一律跳过。**只在发布验证通过、确认无需回滚到更早版本后清理**（`pnpm docker:prune`）。
- **项目隔离**：compose 默认项目名取目录名，默认目录名 `uniplate`。同机演练 / staging 必须用独立目录或 `-p <project>`、独立 env 文件、独立端口与 `POSTGRES_WAL_ARCHIVE_DIR`、独立卷；`prod` 与 `staging` 共用 daemon 会互相覆盖同名镜像（staging 优先独立 daemon）。
- **双实例滚动（#358）**：API 以 `api-blue` / `api-green` 两个常驻槽位运行（`docker-compose.prod.yml` 的 `x-api-common` 锚点共享配置，各自挂独立 spool 卷 `operation_log_spool_blue` / `operation_log_spool_green`），nginx upstream 对二者做被动健康检查与重试（`max_fails=1 fail_timeout=5s`）。发布/回滚用 `scripts/rolling-deploy.sh` 按 blue → green 逐个重建槽位，每次只摘除一个槽位，任一槽位失败时另一槽位继续服务。每个槽位就绪后等待 `ROLLOUT_SETTLE_SECONDS`（默认 6 秒，必须大于 nginx `fail_timeout=5s`）再重建下一槽位，避免 nginx 仍把刚恢复的槽位视为 failed 时停掉另一槽位造成短暂 502。运行时灰度/功能开关见 [功能开关文档](../guides/feature-flags.md)；本地零 5xx 验证：`bash scripts/rolling-restart-check.sh`（或 `pnpm check:rolling`）。

以下命令默认在**发布目录**执行，并先加载发布变量（只放终端变量，不改仓库文件）：

```bash
export ENV_FILE=.env.prod
export COMPOSE_FILE=docker-compose.prod.yml
export COMPOSE_ENV_FILES="$ENV_FILE"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-uniplate}"
dc() { docker compose -p "$COMPOSE_PROJECT_NAME" -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"; }
```

> `COMPOSE_FILE` / `COMPOSE_ENV_FILES` 同时让 `pnpm db:backup` / `db:restore` 等内部调用 `docker compose -p <project> exec ...` 的脚本定位到生产 compose 与 `.env.prod`，避免它们落到开发 `docker-compose.yml`。本 runbook 在 Docker Compose v5.8.1 验证；旧版本若不支持 `COMPOSE_ENV_FILES`，请升级 compose，或改用 `docker compose --env-file "$ENV_FILE" ...` 手动执行对应命令。
> `.env.prod` 权限必须为 `600`；不要把它或真实凭据写进 issue/PR。

## 2. 发布前检查

### 2.1 代码与门禁

- 发布提交已在 `main` 上，CI 必需检查（`pr-metadata` / `unit` / `integration` / `coverage` / `e2e` / `visual` / `docker`）全绿。
- 发布机工作树干净（`git status --porcelain` 无输出），检出目标提交。
- 需要手工复跑时按 `CONTRIBUTING.md`「合并前检查」与 `.github/workflows/ci.yml` 的 `unit` / `coverage` 作业命令；至少执行：

```bash
pnpm install --frozen-lockfile
pnpm test:scripts && pnpm -F @uniplate/database test && pnpm check:structure \
  && pnpm check:migrations && pnpm check:docs && pnpm lint && pnpm check:test-types && pnpm build
pnpm check:pinning
```

需要真实 DB/Redis 的门禁（`check:db-catalog`、`check:schema-drift`、`check:openapi`、集成测试、E2E）按 `CONTRIBUTING.md`「合并前检查」在已 migrate/seed 的测试库上执行。

### 2.2 迁移分类与 preflight

```bash
PREV_TAG="$(sed -n 's/^IMAGE_TAG=//p' "$ENV_FILE" | tail -1)"   # 当前线上 tag
RELEASE_TAG="$(git rev-parse --short=12 HEAD)"
git diff --name-only "$PREV_TAG"..HEAD -- packages/database/prisma/migrations
```

- **首次发布**（`PREV_TAG` 为空）：没有可回滚的上一版镜像；跳过迁移 diff（全部迁移视为新增），仍必须完成下面的备份与 preflight。
- **无输出**：本版无迁移，镜像可纯回滚（第 5 节场景 A）。
- **有迁移**：
  1. `pnpm check:migrations` 必须通过；确认变更是否含 `DROP TABLE` / `DROP COLUMN` / `DELETE FROM` / `ALTER COLUMN TYPE` / `SET NOT NULL` / `STORED` 生成列（规则见 `migration-runbook.md` 第 5 节）。
  2. 在发布前对生产库执行相关只读 preflight（至少对应用到的文件；全部只读，可放在事务内）：

     ```bash
     dc exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -f -' \
       < packages/database/prisma/preflight/preflight-tree-integrity.sql
     # 其他文件：preflight-data-integrity.sql / preflight-menu-path.sql /
     #           preflight-timezone.sql / preflight-legacy-authz.sql
     ```

  3. 给本次迁移归类并写入发布记录：
     - **A 兼容（expand）**：无迁移，或仅新增表 / 可空列 / 新索引等旧代码可继续运行的变更 → 可以只回滚镜像。
     - **B 不兼容（contract）**：删列 / 删表 / 改类型 / 重命名 / 收紧约束 / 语义不可逆 → 旧代码无法在新 schema 上运行；回滚镜像必须同时把数据库恢复到发布前备份或 PITR 时间点。优先拆成 expand → 迁移 → contract 多次发布。
     - **C 破坏性**：`DROP` / `DELETE FROM` 等 → 除本节外，PR 必须按 `migration-runbook.md` 第 10.3 节写清 preflight、备份与恢复步骤；发布前额外做逻辑备份并确认 PITR 基线/WAL 归档健康。

### 2.3 备份与恢复点（必须成功后才能发布）

```bash
# 现状健康与版本
dc ps
curl -fsS http://127.0.0.1:8080/health/ready; echo
dc ps --format '{{.Service}} {{.Image}} {{.Status}}'
dc config --quiet                                  # 校验必填变量与语法（不打印配置）

# 逻辑备份：记录完整路径、大小、时间
COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT_NAME" pnpm db:backup
ls -lh backups/

# PITR 健康（任何生产变更都建议确认；含 B/C 类迁移必须确认）
dc exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres \
  -c "SHOW archive_mode;" -c "SELECT archived_count, failed_count, last_archived_time, last_failed_time FROM pg_stat_archiver;"'
pnpm db:basebackup                                  # 按需：新基线（记录时间点）
df -h . && docker system df                        # 磁盘余量：镜像构建 + 备份 + WAL
```

记录：`PREV_TAG`、`RELEASE_TAG`、备份路径/大小、PITR 基线、`pg_stat_archiver` 是否有失败累积、preflight 结果。

## 3. 发布步骤

```bash
cd <发布目录>
git fetch origin && git checkout <目标提交>
export RELEASE_TAG="$(git rev-parse --short=12 HEAD)"
test -z "$(git status --porcelain)" || { echo "工作树不干净，停止发布"; exit 1; }
echo "上一版=$PREV_TAG 本次=$RELEASE_TAG"

# 1) 用显式 tag 构建四个镜像（seed 属于 seed profile，构建时显式带上；web 的 VITE_API_BASE_URL 从 .env.prod 透传）
IMAGE_TAG="$RELEASE_TAG" dc --profile seed build

# 2) 确认四个镜像都在、tag 一致（记录镜像 ID，回滚时对照）
docker image inspect --format '{{.RepoTags}} {{.Id}}' \
  uniplate-admin-api:"$RELEASE_TAG" \
  uniplate-admin-api-migrate:"$RELEASE_TAG" \
  uniplate-admin-api-seed:"$RELEASE_TAG" \
  uniplate-admin-web:"$RELEASE_TAG"
```

3. 编辑 `$ENV_FILE`：把 `IMAGE_TAG=` 的值设为本次 `$RELEASE_TAG`（可同步把 `SENTRY_RELEASE` 设为同一 tag）。保留 `IMAGE_TAG=$PREV_TAG` 的记录。
4. 启动/重建（不重新构建，只用刚打好的 tag）。**API 常规发布走滚动脚本**，逐槽位重建，避免整栈 `up` 同时替换两个槽位：

```bash
# 4a) 首次部署，或只改了 web / 环境变量：整栈启动/重建
dc up -d --no-build
dc ps -a
dc logs --tail=100 migrate

# 4b) API 发布/回滚（推荐，零停机）：按 blue → green 逐个重建并等 /health/ready
#     脚本会先确保 postgres/redis 运行且 healthy，再执行 migrate，再重建各槽位；
#     每个槽位就绪后等待 ROLLOUT_SETTLE_SECONDS（默认 6s）让 nginx 结束被动摘除期。
export IMAGE_TAG="$RELEASE_TAG"
bash scripts/rolling-deploy.sh --env-file "$ENV_FILE" --no-build
dc ps -a
dc logs --tail=100 migrate
```

- `migrate` 是一次性服务，`api-blue` / `api-green` / `seed` 依赖它 `service_completed_successfully`：整栈 `up` 会等迁移完成后才启动 API；迁移失败时 API 不会切到新版本。失败按 `migration-runbook.md` 第 10 节处理，不要反复 `up`。
- `rolling-deploy.sh` 的 `run --rm migrate` 与整栈 `up` 的 `migrate` 服务使用同一个已构建的 `uniplate-admin-api-migrate:$IMAGE_TAG` 镜像（`--no-build` 不重新构建；如需跳过迁移用 `--no-migrate`）。脚本的 compose 命令继承已导出的 `COMPOSE_PROJECT_NAME` / `ENV_FILE`（`--env-file` 同名文件，`.env.prod` 或 `.env.staging`）；`ROLLOUT_HEALTH_TIMEOUT`（默认 60s）与 `ROLLOUT_SETTLE_SECONDS`（默认 6s）可按需调整。任一槽位就绪失败时脚本以非 0 退出，另一槽位仍在服务；修复后重跑脚本即可收敛。
- 常规发布**不执行 seed**（seed 仅用于首次初始化或明确的数据初始化；需要时 `dc --profile seed run --rm seed`，使用当前 `IMAGE_TAG` 已构建好的镜像，不要加 `--build`；并确认 `SEED_ALLOW_DESTRUCTIVE=true` 是预期）。
- 每个 API 槽位收到 SIGTERM 后优雅关闭（停止新请求 → 等待在途请求 → drain 日志 → 释放连接）；重建期间 nginx 把该槽位摘除并重试另一健康槽位。观察 `dc logs -f api-blue api-green` 确认无启动错误，验证经 nginx 的 `/api/health/ready` 返回 200。

## 4. 发布后验证（全部通过才算发布完成）

```bash
# 1) 容器与镜像版本：api / web 的 IMAGE 应为新 tag；migrate 为 Exited (0)
dc ps -a --format '{{.Service}} {{.Image}} {{.Status}}'   # api-blue / api-green 均应为本版 tag
dc logs --since=10m api-blue api-green | grep -iE '"level":(50|60)|error' | tail -20 || true

# 2) 健康端点（宿主机回环；经 web 走 /api/）
curl -fsS http://127.0.0.1:8080/health/live; echo
curl -fsS http://127.0.0.1:8080/health/ready; echo
curl -fsS http://127.0.0.1/api/health/ready; echo
curl -fsS -o /dev/null -w 'web=%{http_code}\n' http://127.0.0.1/

# 3) 关键接口冒烟：登录 → /auth/me → 菜单树（需要 admin 口令；用 read -s 不进历史）
API=http://127.0.0.1:8080
ORIGIN=https://admin.example.com          # 必须等于 .env.prod 的 CORS_ORIGIN 之一
read -rsp 'admin password: ' ADMIN_PASSWORD; echo
API="$API" ORIGIN="$ORIGIN" ADMIN_PASSWORD="$ADMIN_PASSWORD" node -e '
(async () => {
  const { API, ORIGIN, ADMIN_PASSWORD } = process.env;
  const login = await fetch(`${API}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ username: "admin", password: ADMIN_PASSWORD }),
  });
  const body = await login.json();
  if (!login.ok) throw new Error(`login ${login.status}: ${body.message}`);
  const auth = { authorization: `Bearer ${body.data.accessToken}` };
  const me = await fetch(`${API}/auth/me`, { headers: auth });
  if (!me.ok) throw new Error(`/auth/me ${me.status}`);
  const menus = await fetch(`${API}/sys-menus/tree`, { headers: auth });
  if (!menus.ok) throw new Error(`/sys-menus/tree ${menus.status}`);
  console.log(`smoke OK: login/me/menus, mustChangePassword=${body.data.mustChangePassword}`);
})().catch((error) => { console.error(error); process.exit(1); });
'
unset ADMIN_PASSWORD

# 4) 指标（仅 METRICS_ENABLED=true 时；Token 从 .env.prod 读取，避免命令行留下明文）
if grep -q '^METRICS_ENABLED=true' "$ENV_FILE"; then
  METRICS_TOKEN="$(sed -n 's/^METRICS_TOKEN=//p' "$ENV_FILE" | tail -1)"
  curl -fsS -H "Authorization: Bearer $METRICS_TOKEN" http://127.0.0.1:8080/metrics \
    | grep -E '^(http_requests_total|http_request_duration_seconds|db_pool_connections|redis_ping_duration_seconds|operation_log_|login_log_)' | head -30
  unset METRICS_TOKEN
fi
```

- 有前置 HTTPS 网关时，把 `http://127.0.0.1/` 换成实际域名并确认网关返回 200；`/health/ready` 返回 503 时先查 `dc logs --tail=100 api-blue api-green` 与 PostgreSQL/Redis 状态（`dc ps -a`）。直连 `http://127.0.0.1:8080` 只访问 `api-blue`（`API_BLUE_PORT` 默认 8080，`api-green` 默认 8081），双实例整体健康以经 nginx 的 `/api/health/ready` 与 `dc ps` 两个槽位均为 healthy 为准。
- 发布后验证通过 → 回填发布记录（第 8 节）→ 再执行镜像清理（第 7 节）。

## 5. 回滚决策树

先回答三个问题，再动手：

1. 本次是否已应用数据库迁移？是 A（兼容）还是 B/C（不兼容/破坏性）？
2. 发布后是否已有必须保留的新数据写入？
3. 只是应用代码缺陷，还是迁移失败/数据被改坏？

| 场景 | 判定 | 动作 |
| --- | --- | --- |
| **A. 可镜像回滚** | 无迁移，或仅有 A 类兼容迁移（旧代码可运行在新 schema 上）；本版数据未被新格式污染 | 按 5.1 切回上一版 `IMAGE_TAG`；数据库不回退 |
| **B. 不兼容迁移必须回滚** | 应用了 B/C 类迁移，旧代码无法在新 schema 上运行，且必须撤销本次发布 | 按 5.2：停写 → 恢复数据库到发布前备份/PITR → 启动上一版镜像；评估发布后新数据损失 |
| **C. 迁移执行失败** | `migrate` 退出非 0、`P3018`/`P3009`、残留对象或部分写入 | 按 `migration-runbook.md` 第 10 节：停写、看 `_prisma_migrations.logs`；事务整体回滚可修根因后 `migrate resolve --rolled-back` 重跑；有残留/部分写入走 5.2 恢复 |
| **D. 不可逆 / 新数据不可丢** | 已产生不可丢弃的业务数据，或回退会丢失无法重建的结果 | **不恢复数据库**；按第 6 节前向修复；仅在旧代码兼容时允许回退应用镜像 |

### 5.1 镜像回滚（场景 A）

```bash
# 确认上一版四个镜像仍在本地（保留策略默认保留最近 3 个发布 tag）
docker image inspect --format '{{.RepoTags}} {{.Id}}' \
  uniplate-admin-api:"$PREV_TAG" uniplate-admin-api-migrate:"$PREV_TAG" \
  uniplate-admin-api-seed:"$PREV_TAG" uniplate-admin-web:"$PREV_TAG"

# 编辑 $ENV_FILE：IMAGE_TAG 改回 $PREV_TAG（或临时 IMAGE_TAG="$PREV_TAG" 覆盖）
# API 滚动回滚：逐槽位切回上一版镜像，数据库不再执行迁移（--no-migrate）
export IMAGE_TAG="$PREV_TAG"
bash scripts/rolling-deploy.sh --env-file "$ENV_FILE" --no-build --no-migrate
dc ps -a --format '{{.Service}} {{.Image}} {{.Status}}'
# 只回滚 Web 时（与 API 无关）：编辑 $ENV_FILE 的 IMAGE_TAG 后执行
dc up -d --no-build web
```

- 需要整栈（例如同时切换 Web）时，编辑 `$ENV_FILE` 后执行 `dc up -d --no-build`；两个 API 槽位会一起重建（有短暂不可用），常规场景优先用上面的滚动脚本。
- 回滚日志：`dc logs --tail=100 migrate api-blue api-green`。
- 旧版 `migrate` 镜像只包含它自带的迁移集，**不会**撤销已应用的迁移；正常情况下应报告无待应用迁移并退出 0。若它因 schema 差异报错，停止操作，改走 5.2 / 第 6 节。
- 回滚后重新执行第 4 节验证（健康、登录/me/menus、指标、日志）。记录从执行回滚到 `/health/ready` 200 的耗时。

### 5.2 数据库恢复 + 镜像回滚（场景 B / C 需要恢复时）

1. **停写**（保留卷与现场，不删容器）：
   ```bash
   dc stop api-blue api-green web
   ```
2. **选恢复点**：优先 PITR 到发布前时间点/恢复点（前提：WAL 连续、基线可用）；否则用第 2.3 节发布前逻辑备份。记录恢复点时间与预计丢失的数据窗口（RPO）。
3. **恢复数据库**（二选一，详细参数见 `operations-runbook.md` 第 5 节与 `migration-runbook.md` 第 7 节）：
   - 逻辑备份：
     ```bash
     COMPOSE_PROJECT_NAME="$COMPOSE_PROJECT_NAME" CONFIRM_RESTORE=yes RESTORE_CONFIRM_DB=uniplate \
       pnpm db:restore backups/<db>-<ts>.dump
     ```
   - PITR：按 `operations-runbook.md` 5.2 用 `pnpm db:pitr:restore -- --time '<发布前时间>'` 先恢复到临时实例核对，再按文档把数据回灌或切换卷（不要直接对生产卷操作）。
4. **启动上一版镜像**：`$ENV_FILE` 的 `IMAGE_TAG` 设为 `$PREV_TAG`；API 用 `bash scripts/rolling-deploy.sh --env-file "$ENV_FILE" --no-build --no-migrate`（数据库已恢复，不再跑迁移；需要恢复的旧版 Web 另用 `dc up -d --no-build web`），按第 4 节验证。
5. 确认恢复后的数据一致性（关键表行数、登录、核心页面），记录数据丢失窗口与恢复耗时，并在 issue 中补充事故说明。

> 不要再对已恢复的库直接重放失败迁移；修复后的新迁移应在一次性库演练通过，再以新的 `IMAGE_TAG` 前向发布。

## 6. 迁移不可逆时的前向修复策略

原则：**已 applied 的迁移文件不可修改**（checksum 会不一致）；Prisma 没有 down migration；禁止用 `migrate resolve --applied` 掩盖未执行的迁移，也不要手删 `_prisma_migrations` 行。不可逆变更（`DROP`/`DELETE`/改类型/回填）出错或必须撤销时，优先前向修复：

1. **止血与保留现场**：停止后续发布与回滚；必要时 `dc stop api-blue api-green`（保留 web 只读页面）停写。保留 `migrate` 日志、`_prisma_migrations` 失败/已应用记录，以及当前数据库逻辑备份（若库仍可用）或发布前备份/PITR 点。
2. **先评估是否必须恢复**：若坏数据影响面可控且新数据不可丢 → 前向修复；若数据已损坏且发布后写入可丢失 → 走 5.2 恢复后重新前向发布。决策写进发布记录。
3. **写新的前向修复迁移**（新时间戳目录，不改旧文件）：
   - 数据修正用幂等 SQL（带 `WHERE` 限定与边界，先备份）；
   - 大表 DDL 遵守 `packages/database/README.md` 与 `migration-runbook.md`：加列先可空 / 双写回填 / 后置 `NOT VALID` 约束再校验；大表索引写成迁移内 `IF NOT EXISTS` 并在 `lib/prebuild-indexes.mjs` 登记（由 `migrate.mjs` 事务外 `CONCURRENTLY` 预建）；
   - 需要恢复被删列/表时，用新列/新表 + 回填替代直接改旧迁移。
4. **一次性库演练**：用新迁移在全新/备份恢复的临时库跑 `migrate.mjs`，执行相关 preflight 与 `pnpm check:migrations`、`pnpm check:db-catalog` 校验；参考 `migration-runbook.md` 10.4 的演练方式。
5. **以新 `IMAGE_TAG` 前向发布**：按第 3–4 节执行（不复用失败 tag；API 用滚动脚本 `bash scripts/rolling-deploy.sh --env-file "$ENV_FILE" --no-build`，即保证零停机，同时验证数据修复结果与健康检查）；保留失败 tag 镜像供排查，直到确认不再需要。
6. **记录**：修复迁移名、影响表/行数、验证 SQL 与结果、数据丢失/修复情况、是否补了回归测试与文档。

## 7. 镜像保留与清理

- 约定：每个仓库保留最近 3 个发布 tag（默认 `DEFAULT_KEEP_TAGS=3`）。四个仓库共用同一次发布的 `IMAGE_TAG`，因此一次清理最多移除超过窗口的旧发布；当前运行版本与上一版始终在窗口内（除非手动用 `--keep` 调小）。
- 清理脚本：`scripts/docker-image-retention.mjs`（`pnpm docker:prune`），只匹配发布 tag（短 SHA / `YYYYMMDD-短 SHA`），**不触碰** `latest`、`smoke` 等临时 tag；被任意容器（含已停止）引用的镜像 ID 会跳过；删除只用 `docker image rm <repo>:<tag>`，不带 `-f`。
- 使用时机：发布后验证通过、确认不需要回滚到更早版本之后。故障排查期间不要清理。

```bash
pnpm docker:prune                     # dry-run：列出保留 / 在用跳过 / 将清理的 tag
pnpm docker:prune -- --keep 5         # 临时调整保留数量（也可设 IMAGE_RETENTION_KEEP=5）
pnpm docker:prune -- --apply          # 真正删除旧 tag
```

- 输出应显示保留数与待清理清单；若提示「仍在被容器使用，跳过」，先确认该容器是否可删除（停止的旧容器不会自动消失，必要时人工 `docker rm` 后再清理）。
- 不要在发布前清掉正在回滚目标里的 tag；不要在磁盘告警时顺手 `docker image prune -a`（会连本地构建镜像一起删）。空间不足先 `docker system df` 定位。
- 本次演练验证（2026-12-21，本地）：见第 9 节。

## 8. 发布记录模板

```markdown
### 发布记录 YYYY-MM-DD
- 环境 / 项目名 / 发布人：
- 提交 / IMAGE_TAG / 上一版 IMAGE_TAG：
- 迁移：无 / 迁移名 + 分类（A/B/C）+ preflight 文件与结果 + check:migrations 结果
- 备份：逻辑备份路径 / 大小 / 时间；PITR 基线与最新归档时间
- 门禁：CI 必需检查结果 + 本地补跑命令与结果
- 发布后验证：/health/live、/health/ready、Web、登录→/auth/me→/sys-menus/tree、指标（或未启用）
- 回滚（如有/演练）：原因、目标 tag、耗时、验证结果、是否恢复数据库与 RPO 数据损失
- 镜像清理：执行命令与输出摘要（保留 / 删除 / 跳过）
- 后续事项 / 新 issue：
```

## 9. 演练记录

### 2026-12-21 本地 Docker 发布与回滚演练

- 环境：macOS，Docker 29.10.2（Compose v5.8.1），Node 26.3.1；独立项目 `uniplate-release-drill`，独立 env 文件、端口（API `127.0.0.1:18080`、Web `127.0.0.1:18081` 通过 compose override `!override ports`）、独立卷与 WAL 归档目录；未触碰本地开发容器/数据，演练后已 `down -v` 并删除演练镜像。
- 版本模拟：`deadbeef0001`（上一版）与 `deadbeef0002`（本次发布）均为 12 位十六进制发布 tag；v2 在 v1 基础上临时给 `apps/admin-api/src/main.ts` 加一行启动日志后构建（源码未提交、构建后已改回），使两个 API 镜像 ID 不同、回滚可通过容器镜像 ID 与日志标记对照。
- 构建：`IMAGE_TAG=deadbeef0001 dc --profile seed build` 174s（冷缓存）；`IMAGE_TAG=deadbeef0002 dc --profile seed build` 63s（增量；只改了 API 源码，四个镜像仍以新 tag 一起重建）。发现：`docker compose build` 不加 `--profile seed` 会跳过 seed 镜像，故本 runbook 第 3 节显式带 profile；`docker compose run` 没有 `--no-build` 参数，首次 seed 用 `dc --profile seed run --rm seed`（使用已构建 tag 的镜像）。
- 镜像 ID（`docker image inspect --format '{{.RepoTags}} {{.Id}}'`）：

  | 仓库 | `deadbeef0001` | `deadbeef0002` |
  | --- | --- | --- |
  | `uniplate-admin-api` | `sha256:6c20d2cd6c58...` | `sha256:104cb337972e...` |
  | `uniplate-admin-api-migrate` | `sha256:73e622a921fe...` | `sha256:f90bc2abe51e...` |
  | `uniplate-admin-api-seed` | `sha256:07cd030ab82e...` | `sha256:25f0f9f5a6fd...` |
  | `uniplate-admin-web` | `sha256:7aca6d5a5bc2...` | `sha256:08f030e49a09...` |

- 首次启动 v1：`migrate` 执行 53 个迁移后 `Exited (0)`，API/Web 启动；从 `up -d --no-build` 到 `/health/ready` 返回 `{"code":0,"message":"ok","data":{"status":"ok","database":"connected","redis":"connected"}}` 用时 13s（含首启 migrate）。
- 发布前备份：`COMPOSE_FILE=docker-compose.prod.yml COMPOSE_PROJECT_NAME=uniplate-release-drill BACKUP_DIR=... bash scripts/db-backup.sh` 产出 `uniplate-20261221-134400.dump`（74K，600 权限，耗时 <1s）；`db-restore-drill.sh` 恢复到临时库校验通过（public 表 14 张、`sys_user` 1 行），演练库自动删除。
- 发布 v2（`IMAGE_TAG=deadbeef0002 dc up -d --no-build`）：`migrate` 输出 `No pending migrations to apply.` 并 `Exited (0)`，API 容器镜像变为 `sha256:104cb337972e...`，启动日志出现临时 v2 标记；从 `up` 到 `/health/ready` 200 用时 4s。验证：`/health/live` 200、`/health/ready` 200（database/redis connected）、经 Web `/api/health/ready` 200、Web 首页 200、登录 → `/auth/me` → `/sys-menus/tree` 全部 200、`/metrics` 出现对应 `http_requests_total`（`/health/*`、`/auth/login`、`/auth/me`、`/sys-menus/tree`）。
- 回滚（`IMAGE_TAG=deadbeef0001 dc up -d --no-build`）：API 容器镜像回到 `sha256:6c20d2cd6c58...`，`migrate` 以旧 tag 运行仍 `Exited (0)` 且 `No pending migrations to apply.`，启动日志不再出现 v2 标记（命中 0 次）；从 `up` 到 `/health/ready` 200 用时 4s。回滚后重新执行同一套冒烟：Web 首页 200、`/api/health/ready` 200、登录/me/menus 成功、指标正常。
- 保留清理（`scripts/docker-image-retention.mjs`）：
  - 默认（keep=3）dry-run：4 个仓库共保留 8 个发布 tag，无待清理项。
  - v1 运行中执行 `--keep 1` dry-run：每仓库保留最新 `deadbeef0002`；`api` / `migrate` / `web` 的 `deadbeef0001` 因仍被容器使用被跳过，只有 `uniplate-admin-api-seed:deadbeef0001` 列为待清理（seed 是一次性容器，已随 `run --rm` 移除）。
  - v1 运行中执行 `--keep 1 --apply`：只删除 `uniplate-admin-api-seed:deadbeef0001`，其余 3 个在用 tag 保持不动；`dc down -v` 后再执行 `--keep 1 --apply`，才删除 `api` / `migrate` / `web` 的 `deadbeef0001`，全部发布 `deadbeef0002` tag 保留。
- 结论：显式 `IMAGE_TAG` 构建 → 发布 → 验证 → 切回上一版 → 保留清理全流程可执行；回滚只影响应用镜像，数据库保持现状（本次无新迁移）；备份与恢复演练路径可用。

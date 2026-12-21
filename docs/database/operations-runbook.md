# 运维 Runbook

> 最后核对：2026-12-19。覆盖本地开发与单机 Docker 部署；云上托管数据库/Redis 时只替换连接串部分。

## 1. 拓扑

### 本地（docker-compose.yml）

| 服务 | 端口 | 默认凭据 |
| --- | --- | --- |
| PostgreSQL 16 | 5432 | `user` / `password` / 库 `uniplate` |
| pgAdmin 4（可选 profile） | 5050 | 根目录 `.env` 的 `PGADMIN_DEFAULT_EMAIL` / `PGADMIN_DEFAULT_PASSWORD`（无默认值，启用 profile 时未设置会启动失败） |
| Redis 7 | 6379 | 无密码（可选 ACL，见「Redis 部署姿态」） |

pgAdmin 4 没有默认口令，且默认不启动（`pgadmin` profile）：需在根目录 `.env` 显式设置 `PGADMIN_DEFAULT_EMAIL` 与 `PGADMIN_DEFAULT_PASSWORD`，再用 `docker compose --profile pgadmin up -d` 启动；未设置或为空时 pgAdmin 容器会报错退出（Compose 本身仍能启动，因为未启用 profile 的服务也会被插值）。配置方式见 [README](../../README.md#快速开始)。宿主机端口（5432 / 6379 / 5050）可分别用 `POSTGRES_PORT` / `REDIS_PORT` / `PGADMIN_PORT` 覆盖，供多个 worktree 并存。

应用进程：`pnpm dev:api`（:8080，Node --watch + ts-node）、`pnpm dev:web`（:8081，Vite，`/api` 代理到 :8080 并去前缀）。

### 生产（docker-compose.prod.yml）

服务：`postgres`、`redis`、`migrate`、`seed`（profile）、`api`、`web`、`nginx` 网关。

- 容器 `read_only`、`cap_drop: ALL`、`no-new-privileges`；`backend` 网络 `internal: true`（API 不出网）。
- Redis 不做持久化（AOF/RDB 均关闭，数据目录为 tmpfs）；`api` / `seed` 使用受限 ACL 用户，`default` 用户只留给运维与健康检查。见「Redis 部署姿态」。
- Web 仅暴露 80；前置网关必须终结 TLS 并传 `X-Forwarded-Proto: https`。
- `TRUST_PROXY` 生产不能为 `true`（必须显式列出可信代理）。

## 2. 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `NODE_ENV` | 是 | 无默认值：`development` / `test` / `production`（没有 `staging` 枚举）。独立部署（docker/k8s/pm2）必须显式设置；staging 按 `production` 运行并额外设置 `SWAGGER_ENABLED=true`，见 [staging-runbook.md](./staging-runbook.md) |
| `PORT` | 否 | 默认 8080 |
| `PGADMIN_DEFAULT_EMAIL` / `PGADMIN_DEFAULT_PASSWORD` | 使用 `pgadmin` profile 时必填 | pgAdmin 登录邮箱与口令（根目录 `.env`）；compose 无默认值，未设置或为空时容器启动失败 |
| `DATABASE_URL` / `APP_DATABASE_URL` | 是 | API 运行账号连接串（含 `DB_CONNECTION_LIMIT`、`DB_POOL_TIMEOUT`、`DB_STATEMENT_TIMEOUT_MS` 相关参数） |
| `MIGRATOR_DATABASE_URL` | 生产 migrate/seed | 迁移账号 |
| `REDIS_URL` / `REDIS_PASSWORD` / `REDIS_APP_PASSWORD` | 是 | 缓存与限流存储。生产 `REDIS_URL` 使用 ACL 用户 `app`，密码来自 `REDIS_APP_PASSWORD`；`REDIS_PASSWORD` 是 default 用户（运维/健康检查）密码 |
| `JWT_SECRET` | 是 | 缺失/占位/生产过短直接启动失败 |
| `CORS_ORIGIN` | 否 | 默认 `http://localhost:8081`，逗号分隔多源；`*` 与 credentials 互斥 |
| `COOKIE_SECURE` | 否 | `true`/`false` 覆盖 Cookie Secure；留空按协议/NODE_ENV 判断 |
| `REQUEST_TIMEOUT_MS` | 否 | 默认 30000，0 关闭 |
| `THROTTLE_ENABLED` | 否 | `false` 只在非生产生效 |
| `METRICS_ENABLED` / `METRICS_TOKEN` | 否/生产必填 | `/metrics` 开关与 Bearer 保护（常量时间比较） |
| `SENTRY_DSN` | 否 | 错误聚合 DSN（Sentry / 自托管 GlitchTip 兼容）；仅 `NODE_ENV=production` 且非空时启用，格式非法启动失败 |
| `SENTRY_ENVIRONMENT` | 否 | 上报环境名，默认 `NODE_ENV`（即 `production`）；staging 建议显式设为 `staging` |
| `SENTRY_RELEASE` | 否 | 上报 release，建议使用 commit SHA / 镜像 tag；未设置时上报 `unknown` |
| `ADMIN_IP_ALLOWLIST` | 否 | 逗号分隔 IP/CIDR；需配合正确的 `TRUST_PROXY` |
| `IP_GEO_API_URL` | 否 | 登录日志归属地查询，`{ip}` 占位；默认不外发 |
| `IP_GEO_CIRCUIT_FAILURES` / `IP_GEO_CIRCUIT_COOLDOWN_MS` | 否 | Geo API 熔断：连续失败阈值（默认 5）与冷却时间（默认 30000ms，0 立即探测） |
| `SWAGGER_ENABLED` | 否 | 生产与 staging 默认关闭；staging 显式设为 `true` 开启 `/swagger` |
| `LOG_RETENTION_DAYS` | 否 | 在线日志保留天数，默认 180，`0` 关闭整套保留任务 |
| `LOG_ARCHIVE_RETENTION_DAYS` | 否 | 归档保留天数，默认 365（按 `archived_at`），`0` 关闭清理 |
| `LOG_ARCHIVE_BATCH_SIZE` / `LOG_ARCHIVE_MAX_BATCHES` | 否 | 归档批量，默认 5000 / 100 |
| `API_STOP_GRACE_PERIOD` | 否 | 容器优雅关闭窗口，默认 60s；须 ≥ `REQUEST_TIMEOUT_MS` 秒数 + 20s 的日志 drain 上限 |
| `UV_THREADPOOL_SIZE` | 否 | libuv 线程池大小，默认 4。Argon2id 密码哈希、文件 IO、压缩等共享该池；并发哈希的峰值内存约为线程数 × 32 MiB，调高前先核对容器内存 |
| `POSTGRES_WAL_ARCHIVE_DIR` | 否 | WAL 归档宿主目录（bind mount），默认 `./backups/wal-archive`；内容等同数据库，见第 5.2 节 |

完整示例：`.env.prod.example`；开发用 `apps/admin-api/.env.example`、`packages/database/.env.example`。启动时由 `apps/admin-api/src/config/env.ts` 用 zod 集中校验。

Staging 不是第四种 `NODE_ENV`：定义固定为 `NODE_ENV=production` + `SWAGGER_ENABLED=true`，复用生产校验与 `docker-compose.prod.yml`，变量模板见 [`.env.staging.example`](../../.env.staging.example)，隔离、首次启动与验收步骤见 [staging-runbook.md](./staging-runbook.md)。

### 2.1 连接池容量规划

`max_connections` 是整个 PostgreSQL 实例共享的上限（默认 100，其中包含 `superuser_reserved_connections`，默认 3）。每个 API 副本、迁移、备份和人工 `psql` 都占用连接，扩容前按下面的公式核算：

```text
副本数 × DB_CONNECTION_LIMIT + 运维连接 + superuser_reserved_connections ≤ max_connections
```

- `DB_CONNECTION_LIMIT`：单个 API 进程的 Prisma 连接池上限（默认 20，见 `.env.prod.example` 与 `PrismaService`）。
- 运维连接：迁移 / seed / 备份 / `psql` / 监控等一次性或短连接，部署窗口内按 10 估算；迁移与 seed 不应与 API 长时间并行。
- `superuser_reserved_connections`：默认 3，普通账号不可用，必须计入预算。
- 建议再留约 20% 余量，避免慢查询或连接泄漏把实例打满。

当前生产部署（单副本、`max_connections=100`）：

| 项目 | 连接数 |
| --- | --- |
| API：1 副本 × 20 | 20 |
| 迁移 / seed / 备份 / `psql` | 10 |
| 超级用户保留 | 3 |
| **合计 / 上限** | **33 / 100** |

不同副本数下的预算（其余项按上表）：

| API 副本数 | 已用 | 结论 |
| --- | --- | --- |
| 1 | 33 | 安全 |
| 2 | 53 | 安全 |
| 3 | 73 | 可用，余量开始变小 |
| 4 | 93 | 危险：只剩 7 个连接 |
| 5 | 113 | 超过默认上限，可能出现连接失败 |

注意：

- 同一实例上的其他库、监控采集器、PgBouncer 管理连接也占 `max_connections`，实际可用值只会更小。
- 降低 `DB_CONNECTION_LIMIT` 会牺牲单副本并发能力。先看 `/metrics` 的 `db_pool_connections_waiting`（持续大于 0 说明池已打满），再决定加连接还是加副本。
- 调高 `max_connections` 会增加共享内存与每连接开销，2GB 内存的实例不要盲目调高。

扩容检查清单：

1. 用上面的公式重算预算，确认 `max_connections` 足够并保留约 20% 余量。
2. 检查 `/metrics`：`db_pool_connections_waiting` 是否持续大于 0，`db_pool_connections_used` 是否长期贴住 `DB_CONNECTION_LIMIT`。
3. 需要时调整 `DB_CONNECTION_LIMIT`（`.env.prod`）或 PostgreSQL `max_connections`，重启后生效。
4. 若副本继续增长且上面两项都无法解决，再评估 PgBouncer（见 2.2 节）。
5. 把新的副本数与预算记录回本节，避免下次扩容重新推算。

### 2.2 PgBouncer 评估

**结论：当前单副本不需要 PgBouncer。** 只有副本数增加、`max_connections` 无法继续调高，而 `db_pool_connections_waiting` 又持续大于 0 时才考虑。

- **模式**：必须用 transaction pooling（`pool_mode = transaction`）；session pooling 不节省连接。
- **连接上限**：PgBouncer 的 `default_pool_size` / `max_db_connections` 才是到 PostgreSQL 的真正上限，应用侧 `DB_CONNECTION_LIMIT` 只是到 PgBouncer 的连接数，两边要一起算。
- **Prisma**：连接串需加 `?pgbouncer=true` 关闭 prepared statements（PgBouncer 1.21+ 可用 `max_prepared_statements` 支持）；否则复用连接上的同名 prepared statement 会报错。
- **会话状态**：事务之间不保证保留 `SET`、临时表、`WITH HOLD` 游标等。连接串里的 `options=-c statement_timeout=...` 会落在被复用的 server connection 上，可能影响其他客户端；应改用角色级默认值（`ALTER ROLE ... SET statement_timeout`）或在 PgBouncer 侧统一跟踪。
- **advisory lock**：本项目现有锁都是事务级 `pg_advisory_xact_lock`，事务结束即释放，transaction pooling 下安全；**不要**引入会话级 `pg_advisory_lock`，它会残留在复用的连接上。日志归档不使用 advisory lock（见 [日志归档并发控制决策](./log-archive-lock-decision.md)）。
- **迁移与备份**：`MIGRATOR_DATABASE_URL` 以及备份/恢复工具应直连 PostgreSQL，不要经过 PgBouncer。
- **监控**：`SHOW POOLS`（`cl_waiting`、`sv_active`、`sv_idle`）与 `SHOW STATS`，配合 API 的 `/metrics` 一起看。

### 2.3 密码哈希与进程/副本策略

**结论：不需要 Node cluster；每个 API 容器保持单进程，靠原生线程池 + 两个蓝绿副本承担登录哈希。**

- **算法**：新密码使用 Argon2id（`$argon2id$v=19$m=32768,t=3,p=1$...`），由 Node 内置 `crypto.argon2`（OpenSSL 实现）异步执行，计算发生在 libuv 线程池，不再占用 JS 主线程。参数随哈希保存，调高成本因子后旧哈希仍可校验并在登录成功后自动重哈希。
- **线程池与内存**：`UV_THREADPOOL_SIZE` 默认 4，单次哈希 32 MiB，4 个并发哈希峰值约 128 MiB（API 容器 `mem_limit: 1g`）。线程池同时服务文件 IO、DNS、压缩等任务，不要盲目调大；确需提高登录吞吐时，先按「线程数 × 32 MiB」核算内存，再同步观察事件循环延迟与容器 RSS。
- **旧 bcrypt 哈希**：`$2a$` / `$2b$` / `$2y$` 仍可登录（bcryptjs 兼容分支），成功登录后透明改写为 Argon2id。迁移窗口内单个旧账号的首次登录仍会在主线程分块计算（成本因子 12 时约数百毫秒），每个账号只发生一次；seed 已直接写入 Argon2id，新部署不会产生新的 bcrypt 哈希。
- **进程模型**：`docker-compose.prod.yml` 已是 `api-blue` / `api-green` 双槽位（各 1 个 Node 进程、2 vCPU、1 GB），nginx 轮询并做被动健康检查。再叠加 `cluster` 只会让同一容器内的多个进程争抢同样的 CPU 与内存，还会让指标、日志和优雅关闭按 worker 分裂，因此明确不启用。
- **会话与副本**：Access/Refresh Token 无粘性要求；单会话策略把最近一次 Refresh Token 哈希存在数据库，多标签页/多设备互踢是预期行为，与副本数无关。Redis 故障时登录失败计数退回进程内 Map，多副本下阈值会按实例放大，这是既有的降级取舍。
- **指标**：`/metrics` 是每实例暴露，Prometheus 抓取配置必须保留 `instance` 标签。重点关注 `nodejs_eventloop_lag_p99_seconds`（哈希在主线程时会随并发明显升高）、`db_pool_connections_waiting` 与操作日志队列指标。建议对事件循环 p99 设置告警阈值（例如持续 > 100ms）。
- **压测验证**：API 以 `METRICS_ENABLED=true METRICS_TOKEN=<token> THROTTLE_ENABLED=false` 启动后运行 `pnpm bench:login -- --metrics-token <token> --concurrency 8 --requests 200`，脚本输出登录 p50/p95/p99 与压测期间事件循环 p99 峰值，并按默认阈值（p95 ≤ 800ms、p99 ≤ 1500ms、事件循环 p99 ≤ 100ms）返回非零退出码。

## 3. 健康检查与可观测性

| 端点 | 用途 |
| --- | --- |
| `GET /health` | 汇总健康（`/health/ready` 兼容别名）：database + redis |
| `GET /health/live` | 存活探针：恒 200，不访问依赖；镜像 `HEALTHCHECK` 与 k8s `livenessProbe` 使用 |
| `GET /health/ready` | 就绪探针：DB/Redis 并行探测（单依赖 1.5s 超时、成功缓存 1s、失败缓存 5s），依赖不可用或优雅关闭中返回 503；k8s `readinessProbe` / 负载均衡使用 |
| `GET /metrics` | Prometheus 指标（生产需 `Authorization: Bearer $METRICS_TOKEN`） |

日志：pino（`nestjs-pino`），请求带 `requestId`（`RequestIdMiddleware`），响应头回传，便于前后端对齐报错。

#### 错误聚合（Sentry / GlitchTip）

`AllExceptionsFilter` 对 5xx 与未捕获异常做 best-effort 上报；4xx（含映射后的 Prisma 业务错误）不上报。只有 `NODE_ENV=production` 且设置 `SENTRY_DSN` 时启用；staging 通过 `NODE_ENV=production` + `SENTRY_ENVIRONMENT=staging` 区分，development/test 即使误配 DSN 也不会外发。实现不依赖 Sentry SDK，直接按 Sentry Envelope 协议 POST 到 DSN 对应的 `/api/<project-id>/envelope/`，兼容 Sentry SaaS 与自托管 GlitchTip。

上报 payload 只包含白名单字段：

- 异常 `type`、脱敏后的 `message` 与多行 `stack`（复用 `sanitizeErrorText` / `sanitizeStackTrace`；绝对路径、反引号标识符与敏感键值已打码）；
- `request_id`、`route`（优先 Express 路由模板，否则为不含查询串的 path）、`http_method`、`status_code` tag；
- `user.id`（仅内部用户 ID）、`environment`、`release`。

**不会**上报 `Authorization`、Cookie、请求头、查询串、请求体、用户名/部门或原始请求对象。发送失败静默降级并最多每分钟一条通用告警，不重试、不阻塞错误响应；API 容器必须能访问 DSN 主机（外部 Sentry 需出网，自托管实例可通过内网或独立代理网络）。

验收与排查：

1. 在 staging 的 `.env.staging` 中设置 `SENTRY_DSN`、`SENTRY_ENVIRONMENT=staging` 与 `SENTRY_RELEASE`（commit SHA / 镜像 tag），重启 API。
2. 在聚合平台按 `environment:staging` 过滤。仅在 staging 人工制造一次 500（例如临时收回测试库权限或断开测试依赖），确认 issue 带 `request_id` / `route` / `release`，且其 `tags.request_id` 与错误响应体/响应头中的 `X-Request-Id` 一致。
3. 本地回归：`pnpm -F admin-api test test/sentry-reporting.test.ts test/error-reporting.integration.test.ts`（后者通过本地 mock ingest 服务验证真实 Envelope 与脱敏）。

### Redis 运行指标、告警与降级

Redis 没有单独部署 exporter：admin-api 在 `GET /metrics` 抓取时读取同一实例的
`INFO`、`SLOWLOG LEN`、PING 延迟与归档冲突计数，转换成 Prometheus 指标
（`METRICS_ENABLED=true` 时）。依赖与后台任务指标包括：

| 指标 | 含义 |
| --- | --- |
| `db_pool_connections_open/used/available/waiting` | Prisma 连接池已打开、使用中、空闲与等待获取连接的查询数 |
| `db_query_duration_seconds{operation}` | Prisma 查询耗时直方图，`operation` 为 SELECT/INSERT/UPDATE/DELETE/BEGIN/COMMIT/ROLLBACK/OTHER |
| `external_dependency_requests_total{dependency,outcome}` / `external_dependency_duration_seconds{dependency,outcome}` | 外部依赖调用次数与耗时（`dependency=ip_geo`，`outcome=success/failure/skipped`；skipped 为熔断短路） |
| `external_dependency_circuit_open{dependency}` | 外部依赖熔断状态（1=打开或半开探测中） |
| `redis_ping_duration_seconds` | 最近一次抓取时 PING Redis 的往返耗时（秒） |
| `redis_command_duration_seconds{command}` | RedisService 命令往返耗时直方图，命令名固定白名单（不含用户输入） |
| `log_archive_last_success_timestamp_seconds` | 最近一次日志保留 Cron 完整成功的 Unix 时间戳（秒，0=尚未成功） |
| `log_archive_last_duration_seconds` / `log_archive_running` / `log_archive_running_duration_seconds` | 最近一次运行耗时、是否运行中与已持续时长（判断卡死） |
| `log_archive_archived_rows_total{domain}` / `log_archive_purged_rows_total{domain}` | 定时归档移出在线表、定时清理归档表的累计行数（domain=operation/login） |
| `log_archive_conflict_total` | 归档主键冲突累计数（Redis 计数，7 天滚动 TTL，导出为 Counter） |
| `log_archive_failures_total` | 日志保留任务最终失败的累计次数（重试耗尽或在线归档/归档表清理失败） |
| `log_archive_catch_up_runs_total` | 启动时检测到错过窗口并实际补跑的累计次数 |

Prometheus 抓取、告警规则、Grafana 面板与 80% 水位演练步骤见
[`docker/monitoring/README.md`](../../docker/monitoring/README.md)。

| 指标 | 含义 | 建议阈值 |
| --- | --- | --- |
| `redis_up` | 能否读到 INFO | `0` 持续 2 分钟 |
| `redis_memory_used_ratio` | `used_memory / maxmemory` | `> 0.8` 预警，`> 0.95` 严重 |
| `redis_oom_errors_total` | `errorstat_OOM` 累计数 | 5 分钟内有增量 |
| `redis_rejected_connections_total` | 达到 maxclients 被拒的连接 | 5 分钟内有增量 |
| `redis_evicted_keys_total` | 被淘汰的 key | 默认策略下应恒为 0 |
| `redis_error_replies_total` | 命令错误回复（含 OOM） | 配合 OOM 一起看 |
| `redis_slowlog_length` | 慢日志条数（上限 128） | 持续增长，详情用 `SLOWLOG GET` |
| `log_archive_conflict_total` | 日志归档冲突累计数（主键相同但内容不同而跳过的行，计数 7 天滚动） | 5 分钟内有增量 |
| `log_archive_failures_total` | 日志保留任务最终失败累计数 | 5 分钟内有增量（结合日志排查） |
| `redis_memory_fragmentation_ratio` | RSS / used_memory | 长期 `> 1.5` |
| `redis_rdb_last_cow_size_bytes` / `redis_aof_last_cow_size_bytes` | fork/COW 内存 | 持久化已关闭，应恒为 0；重新开启时单次 `> 128MB` 告警 |
| `redis_aof_rewrite_in_progress` | AOF 重写进行中 | 持久化已关闭，应恒为 0 |
| `redis_aof_last_write_status` / `redis_rdb_last_bgsave_status` | 持久化状态（1=ok） | 持久化已关闭，保留指标以便重新开启时复用 |

#### Redis 部署姿态：可丢弃缓存（issue #222）

**结论：Redis 不是数据库。** 它同时承载缓存、限流、分布式锁和短期认证状态，
但这些 key 要么能从 PostgreSQL 重建，要么只在有限窗口内提供附加保护。
因此生产**不做持久化、不做 Redis 备份**，重启即冷启动。

| 数据 | Key 前缀 | 重启/清空后的影响 | 权威来源 |
| --- | --- | --- | --- |
| 权限、菜单树、部门树、数据范围、用户状态、部门名缓存 | `perm:*`、`cache:*` | 回源数据库重建；短暂变慢，旧权限最多陈旧到 TTL | PostgreSQL |
| 限流窗口 | `throttle:*` | 计数清零，最宽多放行一个窗口；多副本时进程内计数兜底 | 无（短期） |
| 登录失败计数 | `auth:fail:*` | 锁定计数清零，暴力破解窗口变宽 | 无（短期） |
| Access Token 黑名单 | `auth:blacklist:*` | 黑名单丢失；标准登出 / 改密由数据库 `auth_version` 拒绝旧 AT（状态缓存失效失败时最多再存活 30 秒 TTL）；只有写黑名单、未递增 `auth_version` 的窄路径在剩余有效期（≤15 分钟）内仍可用 | PostgreSQL `auth_version` + JWT |
| Refresh Token `jti` | `auth:rt:{userId}` | 缺失时按当前 `jti` 重建并放行；jti 比较不承担防重放 / 防并发，不可用时跳过。旧 RT 仍被数据库 hash 拒绝，并发刷新由条件 UPDATE 保证至多一个成功 | PostgreSQL `refresh_token_hash` |
| Refresh Token family | `auth:rt:fam:{userId}` | 缺失按复用处理（fail-closed）：当前会话被吊销，可能误登出一次 | JWT 的 `fam` + Redis 当前 family |
| 缓存分布式锁 | `*:lock` | 短暂失去互斥：缓存击穿回源 | 无 |
| 日志清理任务状态、日志保留调度状态、归档冲突指标 | `log:cleanup:*`、`log:retention:*`、`metrics:*` | 清理任务下一轮重建；调度状态丢失按无历史处理，最近窗口会幂等补跑一次（多实例严格单跑退化为行锁分摊）；少一个排查信号 | PostgreSQL |
| 创建接口幂等记录（24h TTL） | `idem:*` | 已成功创建请求的重放响应丢失：重试可能再次执行创建；用户/角色/部门及同 path 菜单仍受数据库唯一约束兜底（可能返回 409），**同名不同 path 的菜单可能重复创建** | PostgreSQL（唯一约束，覆盖不全） |

**不可丢的数据全部在 PostgreSQL**：用户、角色、权限、`sys_user.refresh_token_hash`、
`auth_version`。Redis 里的值都是它们的缓存或短期影子。

##### 持久化与恢复：明确不做

- `docker/redis-entrypoint.sh` 固定写入 `appendonly no` 与 `save ""`；`/data` 挂 tmpfs，
  不声明 `redis_data` 卷。容器重启、重建、被 OOM-kill 后数据全部清空，这是设计行为。
- **不提供 Redis 备份/恢复脚本**：黑名单、rotation family 都是某次会话或某条数据库
  记录的影子，单独恢复旧 Redis 可能复活已登出的 Token 或旧 family，比冷启动更危险。
  唯一恢复流程是丢弃 Redis、由应用从数据库重建。
- 重启后的验收：`/health` 恢复、admin 能登录、`/auth/me` 正常；个别用户需要重新登录属于预期。
- 不需要 Redis HA：Redis 不可用时应用按本节的降级表与 `SECURITY.md`「认证链路上的 Redis 边界」
  运行，恢复后自动重建缓存。多副本 API 共享同一实例即可。
- 原「用实际数据集测 AOF rewrite 峰值内存」一项随之作废：持久化已关闭，不存在 rewrite。
  如果将来重新开启持久化，必须在 512m cgroup 下重新实测 COW 峰值。
- 升级后旧的 `redis_data` 卷不再挂载；确认其中的数据按设计可丢弃后再手动删除。
- 如果将来产品要求「重启不掉登录」，那是状态模型变更（例如把会话落到数据库），
  需要配套备份、恢复演练与 HA；只打开 AOF 不够。

##### ACL：应用最小权限

- `default` 用户（`REDIS_PASSWORD`）：全权限，只给运维、健康检查和故障排查。
- `app` 用户（`REDIS_APP_PASSWORD`）：`api` 与 `seed` 使用。只允许
  `auth:*`、`perm:*`、`cache:*`、`log:*`、`metrics:*`、`throttle:*`、`idem:*`
  七个顶层前缀，以及读写、连接握手、`EVAL`、`INFO`、`SLOWLOG LEN`；
  `-@dangerous` 移除了 `FLUSHDB`、`KEYS`、`CONFIG`、`ACL`、`DEBUG` 等。
- **新增顶层 key 前缀时必须同步 `docker/redis-entrypoint.sh`**，否则应用会收到 `NOPERM`。
  前缀与 `packages/contracts` 的 `REDIS_KEYS` 对应。
- 本地开发默认不启用 ACL（E2E 需要 default 用户执行 `FLUSHDB`/`SCAN`）；
  同时设置 `REDIS_PASSWORD` 与 `REDIS_APP_PASSWORD` 即可在本地复现生产 ACL。

##### 开发与生产配置差异

| 项目 | 本地 `docker-compose.yml` | 生产 `docker-compose.prod.yml` |
| --- | --- | --- |
| 认证 | 可选 `REDIS_PASSWORD`，默认无密码 | 强制 `REDIS_PASSWORD` + `REDIS_APP_PASSWORD` |
| 应用 ACL 用户 | 默认关闭（设置两个密码后启用） | 强制启用，`api` / `seed` 使用 `app` 用户 |
| 网络暴露 | `127.0.0.1:6379` | 只在 `backend` 内部网络 |
| `maxmemory` | 默认 `128mb`（本地可用更小值） | 默认 `256mb` |
| `maxmemory-policy` | `noeviction` | `noeviction` |
| 持久化 | 关闭，`/data` 为 tmpfs | 关闭，`/data` 为 tmpfs |
| 容器内存上限 | 无 | `mem_limit: 512m` |

为什么要看内存水位而不只看 `/health`：`/health` 对 Redis 只做 `PING`。`noeviction`
下内存打满时 `PING`、`INFO`、`GET`、`DEL` 仍然成功，只有会分配内存的写命令
（`SET`、`INCR`、脚本里的写操作等）返回 `OOM command not allowed`，所以健康检查
不会变红，必须靠上面的指标告警。

生产默认 `maxmemory 256mb` + `noeviction`（容器上限 512m）：`maxmemory` 必须低于
cgroup 上限，给客户端输出缓冲和分配器碎片留余量（持久化已关闭，不再有 fork/COW）。
因此 80% 就要处理，不能等到 100%：`used_memory_rss` 可能先撞 512m 被内核
OOM-kill，进程被杀比写失败严重得多（锁、黑名单、限流同时丢失）。

#### noeviction 下的降级行为

`noeviction` 保证不静默丢数据，但写满/不可用时各用途的保障会不同程度下降：

| 用途 | 写满或 Redis 不可用时的行为 | 业务影响 |
| --- | --- | --- |
| 认证/授权缓存（权限 5 分钟、菜单树/部门树 10 分钟、用户状态 30 秒、数据范围） | 读失败回源数据库；写失败跳过；版本号递增失败时旧值存活到 TTL | 正确性通常保持（回源），但失效窗口内可能短时使用旧权限/旧菜单，数据库压力上升 |
| 限流（`ThrottlerStorageRedisService`） | `DevSkipThrottlerGuard` 降级为进程内计数（`http_throttler_fallback_active`） | 多副本各自计数，整体阈值变宽，认证接口爆破防护变弱但不会完全放开 |
| 登录失败锁定 | 进程内计数器兜底 | 只在单实例有效；多副本或重启后计数不共享，暴力破解窗口变宽 |
| Token 黑名单（登出） | 写入 / 读取失败只记 error 日志 | 标准登出 / 改密由数据库 `auth_version` 拒绝旧 AT，不依赖黑名单；仅写黑名单、未递增 `auth_version` 的窄路径最长在 Access Token 剩余寿命（≤15 分钟）内可用；Refresh Token 仍受数据库单会话校验拦截 |
| Refresh Token Rotation | 跳过 Redis 的 jti 检测；family 读取失败时按复用处理（fail-closed） | 旧 RT 仍被数据库 `refresh_token_hash` 拒绝，并发刷新由条件 UPDATE 保证只有一个成功；最坏是一次误吊销 / 强制重新登录，无凭据接受窗口 |
| 缓存分布式锁 | 获取失败降级为不加锁执行 | 缓存击穿（并发查库） |
| 归档冲突指标（`metrics:log:archive:conflict`，7 天滚动 TTL） | `INCR` 失败被忽略；`/metrics` 读不到时保留上次采样 | 只是少一个排查信号，不影响归档 |
| 日志保留调度状态/窗口抢占（`log:retention:*`） | 读取视为无历史、抢占降级放行；状态保存失败只告警 | 同一窗口可能重复执行，但每批行锁与幂等写入保证每行只归档一次，不丢数据 |
| 创建接口幂等记录（`idem:*`） | 抢占/读取失败时降级为无幂等执行；完成响应写入失败仍返回本次成功结果并尝试释放占位 | 相同 `Idempotency-Key` 的重试可能再次执行创建：用户、角色、部门与同 path 菜单由数据库唯一约束兜底（409）；同名不同 path 的菜单可能重复创建 |

#### 排查命令

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec redis sh -c '
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli INFO memory stats persistence errorstats
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli CONFIG GET maxmemory maxmemory-policy
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli SLOWLOG LEN
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli SLOWLOG GET 10
'
```

- `INFO memory` 看 `used_memory`、`used_memory_peak`、`used_memory_rss`、
  `mem_fragmentation_ratio`、`maxmemory`；`INFO errorstats` 看 `errorstat_OOM`。
- `SLOWLOG GET 10` 能定位具体慢命令；默认阈值是 10ms、最多保留 128 条。
- 大 key / 热 key 扫描、当前基线与实例拆分阈值见下面的「大 key / 热 key 扫描与实例拆分阈值」。
- 内存打满后先删可重建的缓存和已过期数据，**不要** `FLUSHALL`：锁和 Token 黑名单
  也在同一实例。扩容时 `maxmemory` 与容器 `mem_limit` 必须一起调整，保持
  `maxmemory` 约为上限的一半。
- 容器被 OOM-kill（exit 137）后先 `dmesg`/`docker inspect` 确认内存上限。
  Redis 重启后数据清空是预期行为：确认 `/health` 恢复、能重新登录即可。
  若有人临时重新开启了持久化，再按 Redis 7 多部件 AOF 流程用 `redis-check-aof`
  检查（`--fix` 有数据风险，必须先备份 `/data`）。

#### 大 key / 热 key 扫描与实例拆分阈值

**什么时候跑**：每周低峰期在生产跑一次 `--bigkeys` / `--memkeys` 并记录最大 key；
收到 `RedisMemoryHigh`、`RedisOomErrors`、`RedisSlowlogGrowing` 告警时立即按本节复核；
新增缓存 key 或调整 TTL 的版本在合并前补一次基线。

**扫描命令（本地）**

```bash
# 大 key：按元素数 / 字符串长度（O(N) SCAN；-i 0.1 = 每 100 次 SCAN 休眠 0.1s）
docker compose exec redis redis-cli --bigkeys -i 0.1

# 大 key：按实际内存（内部就是 MEMORY USAGE；--bigkeys 看不出「元素少但单个元素大」）
docker compose exec redis redis-cli --memkeys -i 0.1

# 单个 key 精确复核（SAMPLES 0 = 全量采样；默认只采样 5 个元素，大集合会低估）
docker compose exec redis redis-cli MEMORY USAGE '<key>' SAMPLES 0

# 某个前缀下最占内存的 key（用 SCAN，永远不要用 KEYS）
docker compose exec -T redis sh -c '
  redis-cli --scan --pattern "perm:user:*" | while read -r key; do
    printf "%s %s\n" "$(redis-cli MEMORY USAGE "$key")" "$key"
  done | sort -nr | head -20
'

# 慢日志
docker compose exec redis redis-cli SLOWLOG LEN
docker compose exec redis redis-cli SLOWLOG GET 10
docker compose exec redis redis-cli SLOWLOG RESET   # 排障结束后清空，下次才有干净对比
```

**生产**：同样的命令放进容器并带上密码：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec redis sh -c '
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --bigkeys -i 0.1
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli --memkeys -i 0.1
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli SLOWLOG LEN
  REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli SLOWLOG GET 10
'
```

`--bigkeys` / `--memkeys` 都会遍历整个 keyspace，只在低峰期跑。

**热 key**：`--hotkeys` 只支持 LFU 淘汰策略（`maxmemory-policy` 为
`allkeys-lfu` / `volatile-lfu`），本仓库固定 `noeviction`，不要为了扫描改策略。
改用限时 `MONITOR` 采样（它镜像所有命令、明显降低吞吐，只能开几秒）：

```bash
# 低峰期限时 10 秒，按命令类型统计
docker compose exec -T redis timeout 10 redis-cli MONITOR \
  | awk '$4 ~ /^"/ {gsub(/"/,"",$4); print tolower($4)}' \
  | sort | uniq -c | sort -nr | head
```

`INFO commandstats` 能看到累计的单命令耗时（`usec_per_call`），但不区分 key；
整体延迟用 `redis-cli --latency` / `LATENCY DOCTOR` 看。

**当前基线（2026-12-19，开发实例）**

测量条件：Redis 7.4.12；开发库（seed 的 admin 账号 + 一个临时探针用户，挂超级
管理员角色；24 个菜单、8 个部门、2 个角色；测量后已删除）；在同一实例的独立
逻辑库（db2）中测量，避免混入其他会话的数据；测量时开发实例 `maxmemory=0`
（无上限；现在开发 compose 默认 128mb，生产默认 256mb）。
登录并访问 `/auth/me`、`/sys-menus/tree`、`/sys-menus`、`/sys-depts`、
`/sys-users`、`/sys-roles`、`/sys-logs/*` 后采样。

| key | 类型 | `MEMORY USAGE` | 元素/负载 | 配置 TTL | 说明 |
| --- | --- | ---: | ---: | ---: | --- |
| `cache:menus:tree` | string | 10,304 B | 8,507 B | 10 分钟 | 全量菜单树，当前最大 key |
| `cache:menus:all` | string | 10,304 B | 8,507 B | 10 分钟 | 与 tree 的底层数据相同，重复一份 |
| `cache:depts:tree` | string | 3,136 B | 2,566 B | 10 分钟 | |
| `perm:user:2` | set | 568 B | 24 个权限码 | 5 分钟 | 约 24 B/成员 |
| `cache:user:status:*` | string | 160 B | 78–79 B | 30 秒 | |
| `cache:datascope:2` | string | 128 B | 59 B | 5 分钟 | |
| `auth:rt:*` | string | 96 B | 36 B | 7 天 | jti / family |

合计 13 个 key、约 25 KB（`--bigkeys` 统计：字符串负载 20,068 B + 集合 24 成员）。
`SLOWLOG LEN` 为 0（重置后跑完上述请求仍无慢命令）；容器启动以来的
`INFO commandstats`：`GET` 3.75µs/次、`SMEMBERS` 5.82µs/次、`EVAL` 73.2µs/次。
`used_memory_startup` 约 0.98 MB，业务数据只占很小一部分。

按元素线性外推（同一数据形状，只用于判断量级）：

| key | 实测单价 | 1,000 个元素 | 5,000 个元素 |
| --- | ---: | ---: | ---: |
| `cache:menus:tree` | 约 354 B/菜单 | 约 0.35 MB | 约 1.7 MB |
| `cache:depts:tree` | 约 321 B/部门 | 约 0.31 MB | 约 1.6 MB |
| `perm:user:{id}` | 约 24 B/权限 | 约 24 KB/用户 | 约 120 KB/用户 |

生产实例首次执行后，把同样的表补在这里（数据量不同，结论一律按下面的阈值判断，
不要直接和开发实例的数字比较绝对大小）。

**大 key 判定与结论**

- 判定：单 key 超过 **1 MB** 或集合超过 **5,000 个元素** 记为「大 key」；
  超过 **10 MB** 或占 `maxmemory` 的 **5%**（256mb 下约 12.8 MB）为「必须处理」。
- 当前结论：**保留单 key，不做分片 / hash 分桶**。最大的 key 只有 10 KB，
  离 1 MB 还差两个数量级；按上表单价，菜单约 2,800 个、部门约 3,000 个、
  单用户权限约 4 万个才会到 1 MB。先测量，不提前优化。
- 达到阈值后的处理顺序：先看能否缩短 TTL / 减小 value（例如 `cache:menus:tree`
  与 `cache:menus:all` 共用一份底层树），再评估按用户或子树拆 key；
  锁、黑名单等状态 key 不参与拆分。

**实例拆分阈值**

目前缓存、限流、分布式锁、Token 黑名单共用一个 `maxmemory` 池。满足任一条件时，
把「状态类」迁到独立实例（未拆分前先扩容）：

| 条件 | 阈值 | 动作 |
| --- | --- | --- |
| 容量预警 | `redis_memory_used_ratio > 0.6` 持续 7 天，或峰值 > 0.8 | 清理可重建缓存后复测；仍 > 0.5 就排期拆分 / 扩容 |
| 容量硬限 | > 0.8（`RedisMemoryHigh`）或按趋势 30 天内会到 0.9 | 本周内处理：先同时扩 `maxmemory` 与 `mem_limit`，再拆分 |
| 写失败 | `redis_oom_errors_total` 5 分钟内有增量（任意一次 OOM） | 立即扩容并拆分，不等趋势 |
| 慢命令 | 15 分钟新增 > 10 条（`RedisSlowlogGrowing`）或 p99 > 10 ms 持续 15 分钟 | 先定位大 key / 慢命令；无法消除再拆分 |
| 碎片 | 碎片率 > 1.5 持续 30 分钟 | 扩容、滚动重启或拆分（COW 项已随持久化关闭作废） |

0.6 是「开始排期」线，不是立即拆分线；0.8 或任意一次 OOM 是「必须在下次增长前
完成」线。拆分目标：

- **状态实例**（`noeviction`；按 issue #222 仍不做持久化）：`auth:blacklist:*`、
  `auth:rt:*`、`auth:fail:*`、`throttle:*`、`idem:*`、
  `metrics:*`。这些丢了会在有限窗口内削弱锁、限流或登出语义（逐项影响见
  「Redis 部署姿态」的丢失矩阵），拆分是为了隔离内存与故障域，不是要求持久化。
- **缓存实例**（可重建）：`cache:*`、`perm:*`。丢了只是回源数据库，可以给更大的
  `maxmemory`；是否改用可淘汰策略要另行评估版本号缓存的语义，默认仍 `noeviction`。
- 当前代码只有单个 `REDIS_URL`：拆分需要新增状态实例的连接配置（代码改动）。
  阈值触发时先开 issue；在拆分落地前只能扩容（`maxmemory` 与容器 `mem_limit` 一起调）。

### 索引使用审计

```bash
DATABASE_URL="postgresql://..." pnpm audit:indexes
DATABASE_URL="postgresql://..." pnpm audit:indexes -- --table sys_operation_log --trgm
```

- 数据来自 `pg_stat_user_indexes`（自统计重置或实例启动以来的累计值），连只读账号即可（见 `scripts/setup-db-roles.sql`）。
- `pg_stat_statements` 未启用时报告会明确标注，按 issue #186 启用后再在真实流量下复核。
- 0 命中先对照代码查询路径，再结合足够长的观察窗口判断，不要单凭一次输出删索引。日志表 trgm 索引的复核结论见 issue #196。

### PostgreSQL 参数基线（2 GB / 2 vCPU / SSD）

生产 postgres 容器为 `mem_limit: 2g`、`cpus: 2`，基础参数通过 `docker-compose.prod.yml` 的 `command`（`-c`）设置，不依赖镜像内 `postgresql.conf` 的默认值：

| 参数 | 值 | 依据 |
| --- | --- | --- |
| `shared_buffers` | 512MB | 内存的 25%（pgtune 同类取值） |
| `effective_cache_size` | 1GB | 只影响 planner：2g cgroup 扣除共享内存与连接内存后的保守 page cache 估计 |
| `work_mem` | 4MB | 20 个池连接 × 3 个排序/哈希节点 × 4MB ≈ 240MB 上限 |
| `maintenance_work_mem` | 128MB | 手工 `VACUUM` / `CREATE INDEX` |
| `autovacuum_work_mem` | 64MB | 3 个 autovacuum worker 最多 192MB |
| `max_connections` | 100 | 显式固定，连接预算见 2.1 节 |
| `random_page_cost` | 1.1 | SSD：随机读成本接近顺序读 |
| `effective_io_concurrency` | 200 | SSD 并发 IO（PG16 默认 1） |
| `maintenance_io_concurrency` | 100 | 维护操作的并发 IO |

最坏情况内存预算：512MB（shared_buffers）+ 16MB（wal_buffers）+ 200MB（100 个连接 × 约 2MB）+ 240MB（work_mem）+ 192MB（autovacuum）+ 约 100MB（其他共享内存/开销）≈ 1.26GB，剩余约 0.7GB 给 OS page cache，仍在 2g cgroup 内。

`max_connections` 显式固定为 100：连接预算、副本扩容与 PgBouncer 评估见 2.1 / 2.2 节。每个连接约占 2MB 私有内存，调大连接数前先看上面的内存预算；2GB 实例不要盲目调高（2.1 节已说明 4 副本只剩 7 个连接）。

验证参数已生效：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d postgres \
    -c "SHOW shared_buffers;" -c "SHOW effective_cache_size;" \
    -c "SHOW work_mem;" -c "SHOW maintenance_work_mem;" \
    -c "SHOW autovacuum_work_mem;" -c "SHOW max_connections;" \
    -c "SHOW random_page_cost;" -c "SHOW effective_io_concurrency;"'
```

调整前后做同容器 A/B 压测（两个容器都用 `--memory 2g --cpus 2`，保持同一 scale 与并发）：

```bash
docker exec <容器> pgbench -i -s 20 -U postgres
docker exec <容器> pgbench -S -c 10 -j 2 -T 30 -U postgres   # 只读
docker exec <容器> pgbench -c 10 -j 2 -T 30 -U postgres      # 读写
```

注意：这些值按 2GB 预算推导，只调大 `mem_limit` 不会自动提高它们；反之，把 `mem_limit` 降到 1GB 会让 512MB 共享缓冲挤掉连接内存与 page cache。

## 4. 日志保留策略

- 每天 03:00 由 `LogRetentionService` 执行；启动时检测最近到期窗口（按 `LOG_RETENTION_TIMEZONE` 的本地日期）是否已成功，错过则自动补跑。同一窗口通过 Redis `log:retention:claim:{window}`（`SET NX EX`）抢占，最近成功/失败窗口持久化在 `log:retention:state`（无 TTL，Redis 重启丢失时按无历史处理并幂等重跑）。
- 多副本并发由窗口抢占减少重复执行，并由每批 `FOR UPDATE SKIP LOCKED` + `ON CONFLICT` 行锁安全分摊，不持有 Redis/advisory 全局长锁（见 [并发控制决策](./log-archive-lock-decision.md)）；Redis 不可用时抢占降级放行，仍按行锁保证每行只归档一次。调度方案取舍见 [日志保留调度决策](./log-retention-scheduling-decision.md)。
- 优雅关闭时 `LogRetentionService.drain()` 会停止 Cron、让仓储在完成当前批次后提前结束（不再开启下一批/下一个日志域），最多等待 10s；超时告警后继续关闭。关闭中止不推进最近成功窗口、不计失败次数，并释放窗口抢占以便下次启动补跑。
- 在线日志超过 `LOG_RETENTION_DAYS` → 搬入归档表 → 归档超过 `LOG_ARCHIVE_RETENTION_DAYS` 后清理。
- 管理端「批量清理」接口复用同一路径；注意它目前同步执行（issue #146）。
- 保留期最小值 7 天（接口参数校验）。

## 5. 备份与恢复

> Redis 不在备份范围：它是可丢弃缓存，重启后由应用从 PostgreSQL 重建，
> 见第 3 节的「Redis 部署姿态」。本节只覆盖 PostgreSQL。

### 5.1 逻辑备份（pg_dump）

```bash
pnpm db:backup                                  # backups/<db>-<timestamp>.dump，默认保留 30 天
CONFIRM_RESTORE=yes RESTORE_CONFIRM_DB=<db> pnpm db:restore <dump>
```

- 备份前自动做磁盘空间预检；备份目录 700。
- 恢复会停写、校验 dump、恢复后重放权限与序列；务必先停 API。
- 详细流程见 [migration-runbook.md](./migration-runbook.md) 第 7 节。

### 5.2 PITR：WAL 归档、基线备份与时间点恢复

生产 `docker-compose.prod.yml` 的 postgres 已开启 WAL 归档，这是把 RPO 从「上次手动 dump」缩短到分钟级的前提：

- `wal_level=replica`、`archive_mode=on`、`archive_timeout=60`（低流量时半满的段也会按时归档）。
- `archive_command` 写入 `/var/lib/postgresql/wal-archive`（宿主 `POSTGRES_WAL_ARCHIVE_DIR`，默认 `./backups/wal-archive`）；它拒绝覆盖同名段，并且 `cp` 后 `sync` 成功才返回 0。返回 0 但没落盘会让 PostgreSQL 回收 WAL，恢复链直接断开。
- `docker/postgres-entrypoint.sh` 启动前把归档目录收紧为 700 并交给容器内 postgres；目录不可写时容器直接启动失败，避免归档静默停止。

确认归档正常：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.prod exec postgres \
  sh -c 'psql -U "$POSTGRES_USER" -d postgres \
    -c "SHOW archive_mode;" -c "SELECT * FROM pg_stat_archiver;"'
docker compose -f docker-compose.prod.yml --env-file .env.prod exec postgres \
  sh -c 'ls /var/lib/postgresql/wal-archive | tail'
```

需要告警的信号：`archive_mode` 不是 `on`；`failed_count` 增长或 `last_failed_time > last_archived_time`；归档目录磁盘占用持续增长；`pg_wal` 膨胀（归档失败时 WAL 无法回收）。

每日基线备份（建议 host cron，例如 02:00）：

```bash
pnpm db:basebackup    # backups/pitr/base/<stamp>，保留 PITR_BASE_RETENTION_DAYS（默认 14）天
```

WAL 清理（必须先确认 WAL 已同步到异地，否则删除后无法再恢复）：

```bash
DRY_RUN=1 pnpm db:wal:prune              # 预览：列出早于「最早保留基线」的段
CONFIRM_WAL_PRUNE=yes pnpm db:wal:prune  # 真正删除
```

异地同步（示例，按实际存储工具调整；归档内容等同数据库本身，传输与存储都必须加密并限制访问）：

```bash
rclone sync backups/wal-archive remote:uniplate/wal-archive
rclone sync backups/pitr/base remote:uniplate/base
```

异地保留期不得短于本地基线保留期，否则本地清理后异地也无法恢复更早的时间点。

恢复到指定时间点（不触碰生产数据卷，临时实例只绑定 127.0.0.1）：

```bash
# 按时间
pnpm db:pitr:restore -- --time '2026-12-18 20:30:00+08' \
  --check-sql 'SELECT count(*) FROM sys_user'

# 按 restore point 名 / LSN / 事务号，也可显式指定基线
pnpm db:pitr:restore -- --name before-bad-migration \
  --base backups/pitr/base/20261218-203000 --port 55432
```

- 目标必须晚于所选基线的恢复点；早于基线时只能恢复到基线的一致点，日志里的 `recovery stopping before commit ...` 是正常输出，不代表失败，用 `--check-sql` 核对数据。
- 脚本会自动 promote，打印实际停点、连接方式与清理命令；默认保留临时实例供人工核对，确认后再 `docker rm -f` / `docker volume rm`。
- 恢复配置写在临时卷的 `postgresql.auto.conf`，并用 `recovery.signal` 触发；生产卷完全不参与。

确认数据后如何切回生产：

1. **集群仍可用**（误删/误迁移）：从临时实例 `pg_dump` 目标库，按 5.1 的逻辑恢复流程回灌；不要把临时实例直接当生产用。
2. **集群不可用**（磁盘损坏/无法启动）：用 compose override 把 `postgres_data` 指向恢复出的临时卷后再启动 postgres，验证通过前旧卷保持不动：
   ```yaml
   # /etc/uniplate/pitr-override.yml
   volumes:
     postgres_data:
       name: uniplate-pitr-<stamp>-data
   ```
   ```bash
   docker compose -f docker-compose.prod.yml -f /etc/uniplate/pitr-override.yml \
     --env-file .env.prod up -d postgres
   ```
   验收完成前，每次启动都要带这个 override；确认无误后再把数据迁回标准卷并移除 override。

### 5.3 恢复演练（每季度）

备份跑成功不等于能恢复。每季度用最近一次备份做一次演练，把结果记录在对应 issue（或维护日志）里：

```bash
pnpm db:backup                                    # 1. 先产出一份新鲜备份
DRILL_VERIFY_SQL="SELECT (SELECT count(*) FROM _prisma_migrations) AS migrations, \
  (SELECT count(*) FROM sys_user) AS users" \
  pnpm db:restore:drill backups/<db>-<ts>.dump     # 2. 恢复到一次性演练库并校验
```

- 演练库名为 `uniplate_drill_<时间戳>_<pid>`，校验完自动删除；`DRILL_KEEP=1` 可保留它排查。
- 加密备份（`*.age`）需要 `BACKUP_AGE_IDENTITY_FILE` 指向 age 私钥，并已安装 `age`。
- 只看 `pg_restore -f /dev/null` 能读完 dump 不算演练：至少要核对表数、`_prisma_migrations` 迁移数、关键业务表行数。
- 需要验证应用连通性时，保留演练库，把 API 的 `DATABASE_URL` 指向它启动，确认 `/health`、登录与 `/auth/me` 正常，然后删除演练库。
- 演练记录模板：日期、dump 文件名与大小、耗时、表/迁移/关键表行数、应用登录结果、发现的问题。

**已记录的一次演练（2026-12-19，本地开发库）**：`uniplate-20261219-004956.dump` 恢复后 public 表 16 张、`_prisma_migrations` 54 条、`sys_user` 1 行、`sys_role` 2 行、`sys_menu` 24 行、`sys_dept` 8 行；API 指向演练库后 admin 登录与 `/auth/me` 均正常。演练中还发现：开发库 catalog 残留 PostgreSQL 18 的 `pg_attver` 列选项时，dump 无法恢复到 PG16（`unrecognized parameter "pg_attver"`）——跨大版本来源的库要先清理再做备份。

## 6. 启动 / 停止 / 重启

```bash
# 本地
docker compose up -d
pnpm dev:api
pnpm dev:web

# 生产（首次启动/配置变更）
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build
# 生产滚动发布：逐槽位重建 api-blue / api-green，每个槽位等 /health/ready 通过
bash scripts/rolling-deploy.sh --env-file .env.prod
# 查看日志与指定槽位状态
docker compose -f docker-compose.prod.yml --env-file .env.prod logs -f api-blue api-green
docker compose -f docker-compose.prod.yml --env-file .env.prod ps api-blue api-green
```

API 启用了优雅关闭编排：SIGTERM/SIGINT 后先关闭 HTTP 监听并等待在途请求结束，再并发 drain 操作日志与登录日志（各自上限 20s）以及日志保留任务（等待当前归档批次上限 10s），最后关闭应用释放 Prisma/Redis 连接。默认关闭窗口 60s = 请求超时 30s + 日志并发 drain 20s + 10s 余量；调大 `REQUEST_TIMEOUT_MS` 时要同步调大 `API_STOP_GRACE_PERIOD`。

## 7. 常见故障排查

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `EADDRINUSE :8080/:8081` | 已有开发服务 | `lsof -nP -iTCP:8080 -sTCP:LISTEN` 后停掉旧进程 |
| Vite 报 `Found another Vite dev process ... Pass --bypass-lock` | Vite 8 command lock | 停掉同项目已有 dev server，或加 `--bypass-lock` |
| `pnpm lint` 报 `No tsconfigRootDir was set` | `.dsh-worktrees` 未被 ESLint 忽略（issue #158） | `eslint . --ignore-pattern '.dsh-worktrees/**'`，或按 issue 修配置 |
| 启动失败提示 `JWT_SECRET` | 缺失/占位/生产过短 | 配置强随机密钥 |
| 登录很慢 / 大量 401 | 数据库慢、refresh 并发 | 看 `/metrics` 与 API 日志 requestId；确认前端单飞刷新未被打破 |
| Redis 不可用 | 容器未起/连接串错 | 菜单/权限缓存会降级 DB，但限流存储与 JWT 黑名单受影响，尽快恢复 |
| 操作日志丢失 | 进程崩溃时内存队列未落盘（issue #150） | 查死信表 `sys_operation_log_dead_letter` 与 `OPERATION_LOG_STATS` 指标 |
| `pg_stat_archiver.failed_count` 增长 / `pg_wal` 膨胀 | WAL 归档失败（目录不可写、磁盘满、宿主目录权限） | 看 postgres 日志里的 `archive_command` 报错；确认归档目录可写且空间充足；恢复后 WAL 会自动补归档 |
| postgres 启动即退出，提示 WAL 归档目录不可写 | 宿主目录权限不对（容器内 postgres 为 uid 999） | 修正目录属主/权限；脚本会先 chown 再实测可写 |
| PITR 恢复到的时间点不对 | 目标早于基线、WAL 缺失或被提前清理 | 看恢复日志的实际停点；确认目标晚于基线，且 `db:wal:prune` 没有删掉所需段 |
| 归档接口超时 | 归档在请求链路内执行（issue #146） | 降低 `LOG_ARCHIVE_MAX_BATCHES` 或等待完成后重试 |
| 迁移卡住 | 长事务/锁 | 查 `pg_stat_activity`；树操作有 `lock_timeout` |
| E2E 启动失败 | 8080/8081 被占 | 先停开发服务；或 `E2E_API_PORT`/`E2E_WEB_PORT` |

## 8. 安全基线

- 生产必须 HTTPS 终结；Cookie `Secure` 依赖 `X-Forwarded-Proto`。
- `ADMIN_IP_ALLOWLIST` 只在 `TRUST_PROXY` 正确时有效。
- 数据库最小权限：migrator / app / audit 三账号（`scripts/setup-db-roles.sql`）。
- Redis 最小权限：应用只用 ACL 用户 `app`，不要复用 `default` 的 `REDIS_PASSWORD`。
- 敏感字段默认打码；明文只能通过带数据权限校验的查看接口获取，由服务端写审计日志（`敏感信息查看`）。
- `/swagger` 与 `/metrics` 生产默认关闭/需 token。
- Refresh token 在 httpOnly Cookie；access token 只在内存。

## 9. 发布检查清单

> 发布与回滚的完整流程（`IMAGE_TAG`、发布步骤、回滚决策树、迁移不可逆时的前向修复、镜像保留清理）见 [release-runbook.md](./release-runbook.md)。以下是最小检查清单。

1. `pnpm install --frozen-lockfile`
2. `pnpm test:scripts && pnpm -F @uniplate/database test && pnpm check:structure && pnpm check:migrations && pnpm lint && pnpm check:test-types && pnpm build`
3. `pnpm test:api:cov && pnpm test:web:cov && pnpm check:coverage`
4. 需要 DB 的门禁：`check:db-catalog`、`check:schema-drift`、`check:openapi`、集成测试、E2E。
5. 生产前：备份 → `migrate` → 检查 `/health` → 观察日志与指标。
6. 副本数或 `DB_CONNECTION_LIMIT` 变化时：按 2.1 节重算连接预算并更新记录。

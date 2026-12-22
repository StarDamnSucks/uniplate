# 性能测试

本目录有两套互补的性能资产：

| 资产 | 目的 | 数据规模 | 入口 |
| --- | --- | --- | --- |
| [`api-latency.spec.ts`](./api-latency.spec.ts) | Playwright 单请求 p95 冒烟（登录、用户列表、角色列表） | E2E seed | `pnpm test:performance` |
| [`web-vitals.spec.ts`](./web-vitals.spec.ts) | 关键页面 LCP/INP/CLS 预算（生产构建 + 真实 Chromium，3 次采样取中位数） | E2E seed | `pnpm test:web-vitals` |
| [`k6/`](./k6) | 并发负载、p50/p95/p99、错误率与资源指标 | 独立 perf 库，可灌 1 万用户 / 100 万操作日志 | `pnpm test:perf:smoke` |

Playwright 冒烟只能拦住明显回归；容量结论必须用 k6 在独立 perf 环境上跑。

前端首屏体验的采集口径、预算、基线与生产上报链路见
[`WEB_VITALS.md`](./WEB_VITALS.md)。

## SLO

阈值定义在 [`k6/lib/config.js`](./k6/lib/config.js)，与性能审查报告的建议一致：

| 维度 | 指标 | 目标 |
| --- | --- | --- |
| 通用 | `http_req_duration{expected_response:true}` | p95 < 500ms、p99 < 1000ms |
| 通用 | `http_req_failed` | < 1% |
| 限流 | `http_rate_limited` | < 0.1%（stress/spike < 5%） |
| 列表（用户/角色/日志/部门） | `http_req_duration{kind:list,expected_response:true}` | p95 < 300ms、p99 < 800ms |
| 登录 | `http_req_duration{kind:login,expected_response:true}` | p95 < 800ms、p99 < 1500ms |
| 写操作 | `http_req_duration{kind:write,expected_response:true}` | p95 < 500ms、p99 < 1000ms |
| 操作日志 | `operation_log_lost_total` 增量 | 0 |
| 操作日志 | `operation_log_pending` | 不持续增长，结束后 < 1000 |
| 数据库连接池 | `db_pool_connections_waiting` | 稳态为 0（持续 > 0 说明池已打满） |

目标是先按交互体验定的，跑出基线后再校准；**不要为了变绿直接放宽阈值**。

**429 单列（#413）**：被限流的响应很快返回，但不代表请求被真正处理。压测把 429
单独记为 `http_rate_limited`（`Rate`，客户端每个响应都计入，含登录的原始
`http.post`），在阈值里单列；所有延迟阈值只统计 `expected_response:true`
（2xx 或接口显式声明的 409）的响应，429/5xx 不会稀释 p95/p99。压测环境关闭
限流时该速率应为 0；如果看到 429 并超阈值，先排查限流配置或限流口径，
不要把 429 当成“性能达标”。

## 快速开始

### 1. 准备 perf 环境

```bash
docker compose up -d postgres redis
export DATABASE_URL='postgresql://user:password@localhost:5432/uniplate_perf?schema=public'
export REDIS_URL='redis://localhost:6379/2'

# 首次或需要重建时：迁移 + 基础 seed + 灌入压测数据（会 DROP perf 库的 public schema）
PERF_SEED_RESET=1 node tests/performance/seed-perf-data.mjs
```

数据规模可以按机器能力调整：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PERF_DEPTS` | 500 | 部门数（两层树） |
| `PERF_USERS` | 10000 | 用户数，统一密码 `Perf12345` |
| `PERF_OPERATION_LOGS` | 1000000 | 操作日志数，时间摊在最近 180 天 |
| `PERF_LOGIN_LOGS` | 200000 | 登录日志数 |

脚本只允许写入名称包含 `perf` 的数据库；Redis 默认不清 db0。

### 2. 启动 API

用构建产物而不是 ts-node dev server，避免把编译开销算进延迟：

```bash
pnpm -F admin-api build
NODE_ENV=test PORT=8080 \
  THROTTLE_ENABLED=false METRICS_ENABLED=true METRICS_TOKEN=perf-metrics-token \
  node apps/admin-api/dist/main.js
```

`THROTTLE_ENABLED=false` 只在非生产生效（生产由 `DevSkipThrottlerGuard` 忽略）；
不关限流时登录场景会被 5 次/分钟/IP 直接卡死，列表也会有 429；此时
`http_rate_limited` 阈值会失败，本轮结果不能作为容量结论。

### 3. 运行场景

```bash
pnpm test:perf:smoke     # 1 VU 30s，PR 门禁
pnpm test:perf:load      # 20 VU 5m，基线
pnpm test:perf:stress    # 阶梯到 100 VU，找拐点
pnpm test:perf:soak      # 10 VU 2h，查泄漏
pnpm test:perf:spike     # 5 → 100 → 5 VU，查尖峰恢复
```

本机没有 k6 时，[`run-k6.mjs`](./run-k6.mjs) 会自动回退到固定 digest 的
`grafana/k6` 容器；也可以在命令后追加 k6 原生参数：

```bash
node tests/performance/run-k6.mjs smoke --vus 2 --duration 1m
```

summary JSON 写到 `k6/results/`（已 gitignore）。常用环境变量：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PERF_BASE_URL` | `http://127.0.0.1:8080` | 被测 API |
| `PERF_USERNAME` / `PERF_PASSWORD` | `admin` / `admin123` | 压测账号 |
| `PERF_METRICS_TOKEN` | 空 | 配置后校验操作日志丢失增量 |
| `PERF_READ_WEIGHT` / `PERF_WRITE_WEIGHT` / `PERF_LOGIN_WEIGHT` | 70 / 20 / 10 | 场景权重 |
| `PERF_WRITE_ENABLED` | `1` | 设为 `0` 只读压测（E2E/开发库必须关闭） |
| `PERF_CREATE_USER_ENABLED` | `1` | 是否包含建删用户 |
| `PERF_THINK_TIME_MS` | 200 | 迭代间思考时间 |
| `PERF_DEEP_PAGE_RATIO` | 0.01 | 深分页概率 |
| `PERF_TOKEN_TTL_MS` | 600000 | Access Token 复用时长，超过后重新登录 |
| `PERF_SMOKE_DURATION` / `PERF_LOAD_VUS` / `PERF_SOAK_DURATION` | 30s / 20 / 2h | 各场景时长与并发 |

## 场景内容

每个 VU 的迭代按权重选择：

- **读（70%）**：用户列表（含关键字与深分页）、角色列表、操作日志、登录日志、
  菜单树、`/auth/me`、部门选项；
- **写（20%）**：改用户昵称、给普通角色重新分配菜单、建用户后立即软删；
- **登录（10%）**：重新登录并访问一次 `/auth/me`。

所有请求都带 `name`（接口名）与 `kind`（list/read/write/login）标签，阈值可按
接口或类别单独断言。长时 soak 中每个 VU 每 10 分钟重新登录，避免 15 分钟的
JWT 过期被误判成错误。

## 指标对齐

k6 给出客户端视角的延迟与吞吐；服务端视角同时抓 `/metrics`：

| 关注点 | Prometheus 指标 |
| --- | --- |
| HTTP p99 | `http_request_duration_seconds`（直方图） |
| 事件循环 | `nodejs_eventloop_lag_p99_seconds` |
| 内存 | `process_resident_memory_bytes` |
| DB 连接池 | `db_pool_connections_open` / `used` / `available` / `waiting` |
| 操作日志 | `operation_log_pending`、`operation_log_lost_total`、`operation_log_write_retry_total` |
| 限流降级 | `http_throttler_fallback_active` |
| 429 来源路由 | `http_throttled_requests_total{route}`（按路由模板的 429 累计数） |
| Redis | `redis_up`、`redis_slowlog_length` |

数据库侧：

```sql
-- 连接池 / 锁等待
SELECT state, wait_event_type, wait_event, count(*)
FROM pg_stat_activity WHERE datname = current_database()
GROUP BY 1, 2, 3 ORDER BY 4 DESC;

-- 最慢的查询
SELECT calls, mean_exec_time, rows, query
FROM pg_stat_statements ORDER BY mean_exec_time DESC LIMIT 20;
```

## 报告模板

每次基线或回归都记录：

```text
- 日期 / 提交：
- 机器与运行时：CPU、内存、Node、PostgreSQL、Redis、k6 版本
- 数据集：用户 / 部门 / 操作日志 / 登录日志
- 场景与并发：
- p50 / p95 / p99、RPS、错误率：
- API 进程 CPU / RSS：
- DB 连接池（open/used/waiting）与最慢查询：
- 操作日志 lost 增量 / pending 峰值：
- 结论与后续动作：
```

## 首版基线

- 日期：2026-12-21
- 代码：main@2bca76a（含 #422：密码哈希迁移到原生 Argon2id）
- 机器：macOS，Apple M1 Max（10 核 / 64 GB），Node v26.3.1
- 依赖：PostgreSQL 16、Redis 7.4（本机 Docker）；API 为单进程构建产物；k6 2.4.0（Docker，与 API 共用机器）
- 数据集：10,001 用户、505 部门、12 角色、1,000,000 操作日志、200,000 登录日志
- 场景：`load`，20 VU（20s 爬坡 + 2m 保持 + 20s 回落），非 CI 环境，未做 CPU 隔离

### 混合场景（70% 读 / 20% 写 / 10% 登录）

| 指标 | 结果 |
| --- | --- |
| 请求数 / RPS | 14,150 / 88.1 |
| p50 / p95 / p99 | 10.0ms / **74.7ms** / **152.6ms** |
| 错误率 | 0.00%（0/14150） |
| 列表 p50 / p95 / p99 | 11.4ms / 67.4ms / 102.8ms |
| 登录 p50 / p95 / p99 | 67.7ms / 110.8ms / 182.3ms |
| 写操作 p50 / p95 / p99 | 12.4ms / 85.5ms / 230.5ms |
| API CPU | 约 102% 单核（164.7 CPU 秒 / 160.7s） |
| API RSS | 449 MB（结束时） |
| DB 连接池（结束后） | open 15 / used 0 / waiting 0 |
| 操作日志 | lost 增量 0、pending 0 |

**结论**：全部阈值通过。CPU 已打满单核，20 VU 时接近单进程吞吐上限；继续加压要看
`stress` 的拐点，扩容只能加 API 副本。对比 #422 之前（bcrypt 阻塞事件循环）：
RPS 20 → 88、p95 2.05s → 75ms。

### 只读场景（100% 读，同一数据集与并发）

| 指标 | 结果 |
| --- | --- |
| 请求数 / RPS | 12,460 / 77.7 |
| p50 / p95 / p99 | 9.7ms / **83.6ms** / **161.9ms** |
| 错误率 | 0.00%（0/12460） |
| 列表 p50 / p95 / p99 | 14.2ms / 90.6ms / 174.3ms |
| API CPU | 约 24% 单核（38.1 CPU 秒 / 160.7s） |
| API RSS | 峰值 426 MB |
| DB 连接池 | 峰值 used 11、waiting 2（80 次采样中 2 次 waiting > 0） |
| 事件循环 lag p99 | 峰值 30.9ms |
| 操作日志 | lost 增量 0、pending 0 |

**结论**：纯读的 CPU 余量很大，瓶颈在数据库查询与网络等待，不在事件循环；
连接池偶发等待但远未打满。

### 数据库慢查询（本机多轮压测累计，`pg_stat_statements`）

| calls | 平均耗时 | 语句 |
| --- | --- | --- |
| 5,027 | 61.7ms | `SELECT COUNT(*) ... sys_operation_log` |
| 5,037 | 12.8ms | `SELECT COUNT(*) ... sys_login_info` |
| 3,581 | 1.9ms | `SELECT COUNT(*) ... sys_user` |

操作日志列表的**全量 count** 是最大的数据库成本（合计 310s），与 k6 观察到的列表延迟一致。
后续优化方向（不在本 issue 范围）：日志表的 count 估算、keyset 分页或覆盖索引。

> 以上数字只用于同机同数据集的回归对比，不能与其他机器或 E2E 小数据集横向比较。

### 鉴权链路 Redis 往返合并（#411）

改动前后在同一台机器、同一 `uniplate_perf` 数据集（约 1.1 万用户、508 部门、
100 万操作日志、20 万登录日志）上分别跑只读 `load`：20 VU，10s 爬坡 +
120s 保持 + 10s 回落；`PERF_WRITE_ENABLED=0`、`PERF_READ_WEIGHT=100`、
`PERF_LOGIN_WEIGHT=0`，按上文约定 `THROTTLE_ENABLED=false`。
基线为 `main@0fba739`，改动后为 JwtStrategy 与 PermissionsGuard
各自合并为单次 Lua 快照的版本。四轮压测错误率均为 0，阈值全部通过。

| 场景 | 版本 | 请求数 / RPS | p50 / p95 / p99 | Redis 往返/请求 |
| --- | --- | --- | --- | --- |
| 超管只读 | 改动前 | 11,152 / 79.4 | 12.8 / 117.0 / 203.7ms | 3.14 |
| 超管只读 | 改动后 | 12,017 / 85.6 | 6.6 / 61.5 / 76.6ms | 1.14 |
| 普通用户只读（`perf_user_0`） | 改动前 | 12,337 / 87.9 | 7.4 / 24.1 / 68.5ms | 5.86 |
| 普通用户只读（`perf_user_0`） | 改动后 | 12,576 / 89.3 | 5.8 / 12.3 / 28.8ms | 2.48 |

- 「Redis 往返/请求」按客户端层命令计算：`redis_command_duration_seconds_count`
  的增量（走 `RedisService` 的 GET/EVAL/SMEMBERS 等）加上 `INFO commandstats`
  中 `eval` 增量与指标 `eval` 增量之差（`CacheHelper` 直连客户端的版本化读取
  Lua）。`INFO commandstats` 会把 Lua 内部的 GET/SMEMBERS 也计入命令数，
  不能直接当作网络往返数。
- 改动后黑名单 / 用户状态版本 / 用户状态缓存合并为一次 Lua，权限版本 /
  全局版本 / SMEMBERS 合并为一次 Lua；数据范围缓存仍是原有的单次版本化 Lua。
  限流按上文约定关闭，未计入本次往返数（开启时超管/普通用户列表各再加 1 次）。
- 以上分位数来自单轮 120s 采样，用于同机回归对比，不代表生产容量结论。

## CI

[`ci.yml`](../../.github/workflows/ci.yml) 的 `perf` 作业在每个 PR 上跑 30s smoke：

- 使用 `uniplate_perf` 库与 Redis db2，导入基础 seed；
- 用构建产物启动 API，`THROTTLE_ENABLED=false`、`METRICS_ENABLED=true`；
- k6 阈值失败会让作业变红，但它不是分支保护的必需检查；
- `/metrics`、进程资源、连接池与慢查询随 artifact 留存。

另有两个不在 `perf` 作业里的 Playwright 性能入口：

- `pnpm test:web-vitals` 在必需的 `e2e` 作业中执行，使用生产构建 + `vite preview`
  测关键页面 LCP/INP/CLS，超预算即阻断合并；详见
  [`WEB_VITALS.md`](./WEB_VITALS.md)。
- `pnpm test:performance` 是 API 单请求延迟冒烟，在 nightly 运行。

## 注意事项

- **不要在生产库或开发库上开启写场景**；`PERF_WRITE_ENABLED=0` 只读压测。
- 并发全量替换同一角色的菜单会撞 Prisma 写冲突（`P2034`/`P2028` → HTTP 409），
  这是预期的并发结果，已用 `http.expectedStatuses(200, 201, 409)` 从错误率中排除；
  409 的比例仍然反映锁竞争程度，应随写入占比一起看。
- 单会话策略下 refresh token 只有最近一次有效，k6 只复用 access token，
  不并发压 refresh；刷新链路由认证测试覆盖。
- E2E seed 的数据量太小，p99 没有意义；容量结论必须来自 perf 数据集。
- 不同机器的绝对值不可直接比较，回归对比要在同一环境、同一数据集上做。
- macOS 的容器访问宿主机走 `host.docker.internal`，Linux 使用 `--network host`，
  [`run-k6.mjs`](./run-k6.mjs) 已自动处理。

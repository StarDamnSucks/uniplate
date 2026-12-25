# 监控、可观测性与日志持久性

本文汇总监控与告警、Prometheus 指标、浏览器 Web Vitals、数据库可观测性、OpenTelemetry 链路追踪，以及操作日志的投递语义。监控资产的完整接入步骤见 [docker/monitoring/README.md](../../docker/monitoring/README.md)。

## 监控与告警

完整的 Prometheus 抓取、黑盒健康探测、Alertmanager 规则与 Grafana 面板接入步骤见 [docker/monitoring/README.md](../../docker/monitoring/README.md)。所有阈值均为起始值，需按实际流量与 SLO 调整：

- [Prometheus 抓取示例](../../docker/monitoring/prometheus/prometheus.yml) 与 [blackbox 健康探测配置](../../docker/monitoring/prometheus/blackbox.yml)
- 告警规则：[API / 健康检查 / 操作日志 / Cron](../../docker/monitoring/prometheus/api-alerts.yml)、[Redis](../../docker/monitoring/prometheus/redis-alerts.yml)、[数据库备份 Cron](../../docker/monitoring/prometheus/backup-alerts.yml)
- Grafana 面板：[Uniplate API 概览](../../docker/monitoring/grafana/uniplate-dashboard.json)、[Uniplate Redis](../../docker/monitoring/grafana/redis-dashboard.json)
- 集中日志采集（可选）：[Loki + Alloy 与云日志接入说明](../../docker/logging/README.md)

## 运行指标

`METRICS_ENABLED=true` 时 `GET /metrics` 暴露 Prometheus 指标。操作日志在响应后异步写入：投递前先落本地 spool，写入失败会重试、重试耗尽后进入死信表，在线表或死信确认成功后才删除 spool 文件；相关指标：

| 指标 | 含义 | 建议告警 |
| --- | --- | --- |
| `operation_log_write_success_total` | 成功写入在线表的累计条数 | — |
| `operation_log_write_retry_total` | 写入失败的累计重试次数 | `rate(...[5m]) > 0` 持续 10 分钟时排查数据库 |
| `operation_log_dead_letter_total` | 进入死信表的累计条数 | `increase(...[10m]) > 0` 即告警，需人工补录 |
| `operation_log_lost_total` | 彻底丢失的累计条数（未落盘时队列满丢弃，或落盘失败降级为内存后死信也写入失败） | `increase(...[10m]) > 0` 立即告警 |
| `operation_log_pending` | 当前未完成的写入、落盘与重放任务数 | 持续高于 100 或接近队列上限 |
| `operation_log_spooled_total` | 成功原子落盘的累计条数 | — |
| `operation_log_spool_replayed_total` | 进程启动时从 spool 重放的累计条数 | `increase(...[10m]) > 0` 时确认重启后重放已恢复 |
| `operation_log_spool_failure_total` | spool 落盘、读取或清理失败的累计次数 | `increase(...[10m]) > 0` 立即排查磁盘空间、权限与文件损坏 |
| `operation_log_spool_pending` | 当前仍保留在 spool 等待确认的记录数 | 持续增长或长时间不下降时排查数据库与 spool 目录 |

这些值是进程内累计数，重启后清零，告警请使用 `rate()` / `increase()`。死信记录保存在 `sys_operation_log_dead_letter` 表，人工补录后按运维策略清理。

## 浏览器 Web Vitals

前端生产构建通过 `web-vitals` 采集 LCP / INP / CLS，匿名上报到
`POST /api/metrics/web-vitals`；后端校验指标名与路由白名单后导出
`web_vitals_lcp_seconds{route}`、`web_vitals_inp_seconds{route}` 与
`web_vitals_cls{route}` 三个 Prometheus 直方图，主面板提供按路由的 P75 面板。
需开启 `METRICS_ENABLED=true` 并配置 `METRICS_TOKEN` 才有数据。采集口径、CI
预算与基线见 [tests/performance/WEB_VITALS.md](../../tests/performance/WEB_VITALS.md)。

## 数据库可观测性

- **连接池指标**（`/metrics`）：`db_pool_connections_used`（使用中）、`db_pool_connections_available`（空闲可用）、`db_pool_connections_waiting`（等待获取连接的查询数）。`waiting` 持续大于 0 说明连接池已打满，应结合 `DB_CONNECTION_LIMIT` 与实例数排查。数据来自 Prisma `$metrics`，每次抓取时刷新；读取失败保留上一次采样。
- **慢查询日志**：应用侧由 `DB_SLOW_QUERY_MS`（默认 200ms，`0` 关闭）控制，pino 输出结构化记录（`msg="慢查询"`、`requestId`、`durationMs`、`thresholdMs`、`target`、`query`），只记录带 `$1` 占位符的 SQL 模板，不记录参数值。`requestId` 与响应头 `X-Request-Id` 一致，可直接在日志平台按请求串联。PostgreSQL 侧由 compose 的 `log_min_duration_statement`（`POSTGRES_LOG_MIN_DURATION_MS`，默认 200ms）写入容器日志，并用 `log_parameter_max_length=0` 禁止参数值落盘。
- **外部依赖指标与熔断**：Geo 归属地查询（`IP_GEO_API_URL`）导出 `external_dependency_requests_total{dependency="ip_geo",outcome}`、`external_dependency_duration_seconds{dependency="ip_geo",outcome}` 与 `external_dependency_circuit_open{dependency="ip_geo"}`。连续失败达到 `IP_GEO_CIRCUIT_FAILURES`（默认 5）后熔断，`IP_GEO_CIRCUIT_COOLDOWN_MS`（默认 30000）内不再请求，冷却后只放行一个探测；失败不影响登录流程。
- **pg_stat_statements**：compose 的 postgres 已配置 `shared_preload_libraries`，执行迁移后可 `SELECT * FROM pg_stat_statements LIMIT 1;` 查询语句级统计；`pnpm audit:indexes` 也会使用它。迁移账号不是超级用户时（生产常见），需由 DBA 手动执行 `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`。

## 链路追踪（OpenTelemetry）

默认关闭，不产生任何额外导出或日志字段。在 `.env.prod` / `.env.staging` 配置 `OTEL_EXPORTER_OTLP_ENDPOINT`（如 `http://otel-collector:4318`，SDK 自动追加 `/v1/traces`）后启用，OTLP/HTTP（protobuf）可对接 OpenTelemetry Collector 或 Jaeger all-in-one；`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` 可指定完整 traces 端点（优先于基础端点），`OTEL_SERVICE_NAME` 默认 `admin-api`，`OTEL_SDK_DISABLED=true` 可强制关闭。

- 自动插桩 HTTP、Express、Prisma、ioredis 与 Node `fetch`（undici），W3C `traceparent` 默认透传；`/health*` 与 `/metrics` 不采样。
- 每个 HTTP server span 写入 `http.request_id` 属性（即 `X-Request-Id`）；pino 每条日志在启用时自动附带 `trace_id` / `span_id`，后台任务额外附带 `job_run_id`。
- 定时任务与后台作业（日志归档/保留清理、日志批量清理、RBAC 缓存版本补递增重试）各自包裹一个 `job.*` span，并写入 `job.name`、`job.run_id`、`job.type` 属性；可用 `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` 控制采样。
- 关闭（未配置端点）时 `@opentelemetry/api` 走 no-op，日志格式与原行为保持一致；应用关闭时通过 Nest 生命周期 flush 尚未导出的 span。

## 操作日志持久性与丢失判定标准

操作日志的投递语义是 **at-least-once（至少一次）**，不是 exactly-once，也不是绝对零丢失。具体判定标准如下：

- **已确认不丢**：已成功落盘到 spool 的记录，即使在线表写入失败、死信表也写入失败或进程被 SIGKILL / 崩溃，记录仍保留在磁盘，下次启动按文件顺序重放。写库或死信成功但尚未删除 spool 文件时崩溃，重启后会再次投递，在线表或死信表可能各出现一条重复记录；这是 at-least-once 的正常代价，人工补录 / 统计时可按 `operationTime` 与业务字段去重。清理 spool 文件失败不会记入 `lost`，只计入 `spool_failure_total` 并在下次启动时重放。
- **可能丢失（第 1、2 种计入 `operation_log_lost_total`）**：
  1. 未启用 spool，或 spool 落盘失败已降级为内存投递后，进程内队列达到上限（默认 10,000）被丢弃；
  2. 落盘失败降级为内存后，重试耗尽且死信也写入失败；
  3. spool 读取失败或文件损坏（损坏文件被隔离为 `.corrupt`）、所在磁盘 / 持久卷损坏或丢失。读取失败和文件损坏本身不计入 `lost`，只计入 `operation_log_spool_failure_total` 并保留文件；若磁盘随后损坏导致无法恢复则实际丢失。
- **不在投递语义覆盖范围（不产生日志）**：未认证的 `@Public` 请求、未标注 `@BizLog` 的接口、响应拦截回调执行前进程已崩溃、日志 payload 在内存中构建阶段崩溃，以及本地磁盘 / 持久卷本身损坏、丢失。spool 无法防止磁盘写满：落盘失败会计入 `operation_log_spool_failure_total`，随后降级为内存投递并可能最终计入 `lost`，因此仍需监控 spool 目录所在磁盘容量和 `operation_log_spool_pending`。
- **配置**：`OPERATION_LOG_SPOOL_DIR` 指定 spool 目录，未配置时默认 `<cwd>/data/operation-log-spool`，`NODE_ENV=test` 未显式配置时关闭；显式设为 `off` / `false` / `disabled` 可关闭（仅建议本地调试，关闭后退化为纯内存队列）。每个实例必须使用独立的本地持久目录，不要跨实例共享同一目录，否则同一记录会被多个实例重复重放。单个 spool 文件采用临时文件写完、`fsync`、原子 `rename` 后才视为落盘；损坏文件会被改名为 `*.corrupt` 保留现场，排查后人工清理。

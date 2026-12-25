# Uniplate 监控与告警参考资产

本目录提供可直接落地的 Prometheus 抓取示例、Alertmanager 告警规则与 Grafana 面板（issue #356）。Prometheus / Grafana 不随应用默认启动，部署方按本文接入到自己的监控栈即可。

> **所有阈值均为起始值，必须按实际流量、SLO 与压测基线调整。** 规则里的 `job="uniplate-api"`、`job="uniplate-health"` 与 `prometheus.yml` 的 job 名对应；改名时两边要同步。

## 资产清单

| 文件 | 用途 |
| --- | --- |
| [`prometheus/prometheus.yml`](prometheus/prometheus.yml) | Prometheus 抓取模板：API `/metrics`、Prometheus 自身、blackbox-exporter 主动健康探测；含可选 node_exporter 注释示例 |
| [`prometheus/blackbox.yml`](prometheus/blackbox.yml) | blackbox-exporter 的 `http_2xx` 模块，供 `/health/ready` 探测 |
| [`prometheus/api-alerts.yml`](prometheus/api-alerts.yml) | API 可用性、5xx 比例、P95 延迟、健康检查、操作/登录日志、限流降级、日志归档 Cron 规则 |
| [`prometheus/redis-alerts.yml`](prometheus/redis-alerts.yml) | Redis 可用性、内存、OOM、连接、持久化与慢日志规则 |
| [`prometheus/backup-alerts.yml`](prometheus/backup-alerts.yml) | 数据库备份失败与 Cron/Timer 未运行规则 |
| [`grafana/uniplate-dashboard.json`](grafana/uniplate-dashboard.json) | 主面板：HTTP RED、健康探测、操作日志、spool、RBAC 缓存补偿、连接池、限流降级、外部依赖熔断与浏览器 Web Vitals |
| [`grafana/redis-dashboard.json`](grafana/redis-dashboard.json) | Redis 专用面板：内存、错误/OOM、碎片率、fork/COW 与慢日志 |

## 前置条件

1. **admin-api 开启 `/metrics`**：设置 `METRICS_ENABLED=true`（默认关闭）和随机生成的 `METRICS_TOKEN`。启用后 `/metrics` 使用 `Authorization: Bearer` 保护，未配置 Token 时拒绝访问。
2. **凭据文件**：把 Token 原值（不要带 `Bearer ` 前缀）写入独立文件，例如 `/etc/prometheus/uniplate-metrics-token`，并确保 Prometheus 进程可读。该文件不要提交到仓库。
3. **主动健康探测**：部署 blackbox-exporter，挂载 [`prometheus/blackbox.yml`](prometheus/blackbox.yml) 并通过 `--config.file` 指定；确认 Prometheus 能访问 `blackbox-exporter:9115`。不使用 blackbox-exporter 时，从抓取配置删除 `uniplate-health` job，并忽略/删除两条 `HealthProbe` 告警，否则 `/health/ready` 失败不会告警。
4. **备份指标（可选）**：数据库备份通过 node_exporter textfile collector 暴露 `uniplate_db_backup_*` 指标，安装方式见 [`docker/backup/README.md`](../backup/README.md)。要启用备份告警，需要在 node_exporter 抓取配置中采集 textfile 目录，并取消 [`prometheus/prometheus.yml`](prometheus/prometheus.yml) 末尾 `node-exporter` job 的注释后改成实际地址。未采集该指标时 `backup-alerts.yml` 的表达式为空，不会误报。

## Prometheus 抓取与规则接入

把配置挂载到 Prometheus（容器路径可自定义，但要同步修改配置里的 `rule_files` 与 `credentials_file`）。例如在 compose 中：

```yaml
services:
  prometheus:
    volumes:
      - ./docker/monitoring/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - ./docker/monitoring/prometheus/blackbox.yml:/etc/blackbox/blackbox.yml:ro
      - ./docker/monitoring/prometheus/api-alerts.yml:/etc/prometheus/rules/api-alerts.yml:ro
      - ./docker/monitoring/prometheus/redis-alerts.yml:/etc/prometheus/rules/redis-alerts.yml:ro
      - ./docker/monitoring/prometheus/backup-alerts.yml:/etc/prometheus/rules/backup-alerts.yml:ro
      - ./secrets/uniplate-metrics-token:/etc/prometheus/uniplate-metrics-token:ro
```

部署时至少检查以下项：

- `prometheus.yml` 中的 targets `api-blue:8080`、`api-green:8080` 是 compose 内部的两个 API 槽位名（双实例滚动发布）；独立部署改成每个 admin-api 实例的 `host:port`。多副本请把所有实例都列进 `targets`，否则告警和面板只看到一个副本。
- 规则目录 `/etc/prometheus/rules/` 下必须同时有三个 `*-alerts.yml`，`rule_files` 使用的是绝对路径。
- 确认 Prometheus 容器内的 Token 文件权限可读；可以用 `promtool check config` 验证规则引用与语法。
- 健康探测目标 `http://api-blue:8080/health/ready`、`http://api-green:8080/health/ready` 返回非 2xx（例如数据库/Redis 不可用时返回 503）会让 `probe_success` 变为 `0`。

### 本地校验

验收命令（使用固定版本 Prometheus 镜像，不需要在宿主机安装 promtool）：

```bash
docker run --rm \
  -v "$PWD/docker/monitoring/prometheus:/work:ro" \
  --entrypoint /bin/promtool \
  prom/prometheus:v3.1.0 check rules \
  /work/api-alerts.yml /work/redis-alerts.yml /work/backup-alerts.yml
```

校验抓取配置（把 `/path/to/uniplate-metrics-token` 换成实际 Token 文件；仅做语法校验时可用临时空文件占位）：

```bash
docker run --rm --entrypoint /bin/promtool \
  -v "$PWD/docker/monitoring/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro" \
  -v "$PWD/docker/monitoring/prometheus/api-alerts.yml:/etc/prometheus/rules/api-alerts.yml:ro" \
  -v "$PWD/docker/monitoring/prometheus/redis-alerts.yml:/etc/prometheus/rules/redis-alerts.yml:ro" \
  -v "$PWD/docker/monitoring/prometheus/backup-alerts.yml:/etc/prometheus/rules/backup-alerts.yml:ro" \
  -v "/path/to/uniplate-metrics-token:/etc/prometheus/uniplate-metrics-token:ro" \
  prom/prometheus:v3.1.0 check config /etc/prometheus/prometheus.yml
```

仓库单测也覆盖了监控资产的完整性（规则文件引用、验收清单信号、每条规则的 severity/annotations、dashboard 结构与根 README 链接）：

```bash
node --test scripts/__tests__/monitoring-assets.test.mjs
```

## 告警规则与起始阈值

### API、健康检查与后台任务（`api-alerts.yml`）

| 告警 | 起始条件 | 说明 / 调整建议 |
| --- | --- | --- |
| `UniplateApiMetricsMissing` | `absent(up{job="uniplate-api"})` 持续 10 分钟 | 没有 API 抓取目标即告警；避免删除 job 后告警静默消失 |
| `UniplateApiTargetDown` | `up{job="uniplate-api"} == 0` 持续 2 分钟 | `/metrics` 抓取失败；检查 API、网络、Token 与 `METRICS_ENABLED` |
| `UniplateApiHealthProbeMissing` | `absent(probe_success{job="uniplate-health"})` 持续 10 分钟 | 健康探测任务缺失；确认 blackbox-exporter |
| `UniplateApiHealthProbeFailing` | `probe_success{job="uniplate-health"} == 0` 持续 1 分钟 | `/health/ready` 返回非 2xx；先核对 API、PostgreSQL、Redis |
| `UniplateApiHigh5xxRatio` | 5 分钟 5xx 占比 > 5%，持续 10 分钟，且总流量 ≥ 0.1 req/s | 起始值；按业务错误预算调整；低流量改看绝对错误数 |
| `UniplateApiCritical5xxRatio` | 5 分钟 5xx 占比 > 20%，持续 5 分钟，且总流量 ≥ 0.1 req/s | 立即处理；结合 route、日志与 Sentry |
| `UniplateApiHighP95Latency` | 全站 P95 > 1 秒，持续 10 分钟，且总流量 ≥ 0.1 req/s | 起始值；按接口基线与 SLO 调整 |
| `UniplateApiCriticalP95Latency` | 全站 P95 > 3 秒，持续 5 分钟，且总流量 ≥ 0.1 req/s | 检查连接池等待、慢查询、Redis、事件循环 |
| `UniplateOperationLogLost` | 10 分钟 `increase(operation_log_lost_total)` > 0 | 操作日志彻底丢失，critical；检查 spool 磁盘与死信 |
| `UniplateOperationLogDeadLetter` | 10 分钟 `increase(operation_log_dead_letter_total)` > 0 | 进入死信表，人工补录；死信超过 10 条可提高严重级别 |
| `UniplateOperationLogRetrying` | 5 分钟窗口有重试增量，持续 10 分钟 | 写入持续重试，优先查 PostgreSQL 与连接池 |
| `UniplateOperationLogSpoolFailure` | 10 分钟 `increase(operation_log_spool_failure_total)` > 0 | spool 落盘/读取/清理失败，检查空间、权限与损坏文件 |
| `UniplateOperationLogPendingHigh` | 单实例 `operation_log_pending` > 100，持续 10 分钟 | 起始值；队列默认上限 10,000，按正常流量调整 |
| `UniplateOperationLogSpoolPendingHigh` | 单实例 `operation_log_spool_pending` > 100，持续 15 分钟 | spool 待确认积压；核对数据库/死信与 spool 文件 |
| `UniplateLoginLogLost` | 10 分钟 `increase(login_log_lost_total)` > 0 | 登录日志没有死信表，丢失即 critical |
| `UniplateLogArchiveConflict` | 10 分钟 `increase(log_archive_conflict_total)` > 0 | 归档主键冲突，记录被跳过未删除 |
| `UniplateThrottlerFallbackActive` | `http_throttler_fallback_active == 1` 持续 2 分钟 | Redis 限流存储不可用，已降级为单进程计数 |
| `UniplateGeoLookupCircuitOpen` | `external_dependency_circuit_open{dependency="ip_geo"} == 1` 持续 5 分钟 | Geo 归属地查询连续失败已熔断，冷却期内不再请求；检查 `IP_GEO_API_URL` 与网络，失败不影响登录 |
| `UniplateLogArchiveCronStale` | 超过 26 小时没有新的成功时间，持续 10 分钟 | 应用内日志归档每天 03:00 运行，26 小时 = 日周期 + 2 小时宽限；依赖 admin-api 导出的 `log_archive_last_success_timestamp_seconds`，首次成功前不会产生序列 |

5xx 比例与 P95 规则都带 **0.1 req/s** 的最低流量门槛，避免低流量下一条失败请求就把比例推到 100%。业务量低时请降低门槛，或改用绝对错误数告警。

### Redis（`redis-alerts.yml`）

Redis 没有单独 exporter：admin-api 在 `GET /metrics` 抓取时读取同一实例的 `INFO`、`SLOWLOG LEN` 并转为 Gauge。

| 告警 | 起始条件 | 说明 |
| --- | --- | --- |
| `RedisMetricsMissing` | `absent(redis_up)` 持续 10 分钟 | 整个 Redis 指标缺失，先查抓取而不要等 `RedisDown` |
| `RedisDown` | `redis_up == 0` 持续 2 分钟 | 缓存、限流、锁与 Token 黑名单都会降级 |
| `RedisRejectedConnections` | 5 分钟拒绝连接增量 > 0 | `maxclients` 或文件描述符不足 |
| `RedisMemoryHigh` | 水位 > 80%，持续 5 分钟 | `noeviction` 下预留客户端缓冲与碎片空间 |
| `RedisMemoryCritical` | 水位 > 95%，持续 2 分钟 | 即将 OOM 写失败 |
| `RedisOomErrors` | 5 分钟 OOM 错误增量 > 0 | 已经丢写，按运行手册的降级表处理 |
| `RedisEvictedKeys` | 15 分钟淘汰 key 增量 > 0 | 默认策略是 `noeviction`，不应出现淘汰 |
| `RedisFragmentationHigh` | 碎片率 > 1.5，持续 30 分钟 | RSS 明显高于 `used_memory`，可能先撞 cgroup |
| `RedisAofRewriteStuck` | AOF 重写进行中 > 15 分钟 | 默认关闭持久化，重新开启时生效 |
| `RedisForkCowHigh` | 单次 RDB/AOF COW > 128MB，持续 5 分钟 | 叠加内存可能触发 OOM-kill |
| `RedisPersistenceFailing` | AOF 写入或 RDB bgsave 状态为 0，持续 5 分钟 | 检查磁盘与持久化日志 |
| `RedisSlowlogGrowing` | 15 分钟慢日志增长 > 10，持续 5 分钟 | 用 `SLOWLOG GET` 查看具体命令 |

### 数据库备份 Cron（`backup-alerts.yml`）

| 告警 | 起始条件 | 说明 |
| --- | --- | --- |
| `UniplateDbBackupFailed` | `uniplate_db_backup_last_attempt_success == 0` 持续 5 分钟 | 最近一次备份失败，检查日志、磁盘、密钥与远端 |
| `UniplateDbBackupCronMissed` | `time() - max(uniplate_db_backup_last_success_timestamp_seconds) > 30h` 持续 10 分钟 | 30 小时 = 每日周期 24 小时 + 6 小时宽限；Cron/systemd timer 未运行或持续失败都会触发 |

### Web Vitals（浏览器体验指标）

前端生产构建通过 `web-vitals` 采集 LCP / INP / CLS，在页面隐藏或卸载时
以 `fetch(..., { keepalive: true })` 匿名上报到 `POST /api/metrics/web-vitals`
（控制器路径为 `/metrics/web-vitals`）。后端只接受
`@uniplate/contracts` 中固定的指标名与页面路由白名单，再写入以下 Prometheus
直方图（LCP/INP 由毫秒换算为秒，CLS 无量纲，标签均为 `route`）：

| 指标 | 含义 | CWV good 阈值 |
| --- | --- | --- |
| `web_vitals_lcp_seconds` | 首屏最大内容绘制耗时 | ≤ 2.5s |
| `web_vitals_inp_seconds` | 交互到下一次绘制耗时 | ≤ 200ms |
| `web_vitals_cls` | 累计布局偏移 | ≤ 0.1 |

主面板 `Uniplate API 概览` 底部已有三个按路由展示 P75 的面板。**前置条件**：
生产环境需开启 `METRICS_ENABLED=true` 并配置 `METRICS_TOKEN`（与抓取 `/metrics`
相同）；未开启时上报端点仍返回 202 但会丢弃采样。上报是匿名的，不携带
用户身份或页面内容，仅含指标值、指标名与白名单路由标签。

阈值调整原则：

- **比例类**（5xx）先看业务 SLO 和错误预算；告警前保留足够流量门槛，避免低流量噪声。
- **延迟类**（P95）以接口基线为准；起始 1 秒/3 秒不是生产承诺。
- **积压类**（pending/spool）按正常峰值、队列容量与处理耗时调整，起始 100 条应结合实例数和流量复核。
- **Cron 类**以“周期 + 宽限”设置；备份与日志归档都是每日任务，分别用 30 小时与 26 小时作为宽限。

## Alertmanager 路由示例

按需修改接收器（邮件、钉钉、企业微信等）：

```yaml
route:
  receiver: default
  routes:
    - matchers: ['severity="critical"']
      receiver: oncall
      continue: true
receivers:
  - name: default
  - name: oncall
```

## Grafana 面板

### 导入

1. 打开 Grafana：**Dashboards → New → Import**，上传 [`grafana/uniplate-dashboard.json`](grafana/uniplate-dashboard.json) 或 [`grafana/redis-dashboard.json`](grafana/redis-dashboard.json)。
2. 两个 dashboard 都使用 `DS_PROMETHEUS` 数据源变量；导入页或在面板工具栏中选择已接入的 Prometheus 数据源后点击 **Import**。
3. 主面板包含：API 在线抓取目标、请求速率、5xx 比例、P95 延迟、限流降级实例、健康探测、操作日志丢失/死信、操作日志与 spool 速率、待处理任务、登录日志与 RBAC 缓存补偿、数据库连接池、限流兜底请求速率、Geo 归属地查询失败与熔断。
4. Redis 面板包含：内存水位、内存构成、OOM/错误/拒绝连接速率、碎片率、fork/COW、慢日志和 AOF 重写状态。持久化默认关闭（见运行手册的「Redis 部署姿态」），fork/COW 与 AOF 面板应恒为 0，保留它们只是为了重新开启持久化时可直接复用。

主面板的「健康探测」需要 `uniplate-health` job；没有部署 blackbox-exporter 时该面板会显示 No data，这是预期提示，不代表 API 宕机。

## 多副本与指标口径说明

- **HTTP 5xx 比例与延迟**：对所有实例做 `sum` 后计算，避免对每个实例的比例再取平均导致失真；按路由排查时使用 `route` 标签（服务端已把未匹配路由归一化为 `unmatched`，不直接使用原始 path）。
- **操作日志 / 登录日志 / 限流降级**：统计对象在进程内，`instance` 标签区分副本；告警使用 `increase()`/`rate()`，不要用绝对值判断增量，进程重启后累计值会清零。累计指标 `*_total` 以 Counter 导出，`increase()`/`rate()` 能识别复位；`operation_log_pending`、`operation_log_spool_pending` 等当前积压保持 Gauge。
- **Redis 内存水位**：多副本会各自抓到同一 Redis 的相同指标（`instance` 不同），告警用 `max` 或去重，**不要对内存水位求和**。
- **日志归档 Cron**：`UniplateLogArchiveCronStale` 依赖 admin-api `/metrics` 导出的 `log_archive_last_success_timestamp_seconds`。上线后请确认 `/metrics` 能看到该序列，并等待一次每日归档成功后再依赖此告警；另可结合 `log_archive_running` 与 `log_archive_running_duration_seconds` 判断任务是否卡死。`LOG_RETENTION_DAYS=0` 关闭保留任务时该序列不会推进，请同时停用此告警。

## 80% Redis 水位告警演练

只在 staging / 本地实例做，**不要在生产 Redis 上演练**。演练会主动制造 OOM。

1. 确认 Prometheus 已抓取到 `redis_up 1`，且 `redis-alerts.yml` 已加载。
2. 进入演练实例的 Redis 容器（staging / 本地；生产不要做）：
   ```bash
   docker compose exec redis sh
   export REDISCLI_AUTH="$REDIS_PASSWORD"
   ```
3. 记录当前上限，再临时调低（`maxmemory` 是运行时可改参数）：
   ```bash
   redis-cli CONFIG GET maxmemory
   redis-cli CONFIG SET maxmemory 32mb
   ```
4. 写入约 24MB 数据把水位推过 80%（不要超过上限，避免制造 OOM）：
   ```bash
   # 有密码时 redis-benchmark 需要 -a（会短暂出现在容器的进程列表，仅限演练环境）
   redis-benchmark -a "$REDIS_PASSWORD" -t set -n 24000 -d 1024 -r 1000000 -q
   redis-cli INFO memory | grep -E 'used_memory:|maxmemory:'
   ```
5. 在 Prometheus 确认 `redis_memory_used_ratio > 0.8`，等待 `for: 5m` 后 `RedisMemoryHigh` 变为 firing，并确认 Alertmanager 收到通知。
6. 继续写一点直到出现 OOM（可选，用于验证 `RedisOomErrors`），然后恢复上限并清理演练 key：
   ```bash
   redis-cli CONFIG SET maxmemory 256mb
   redis-cli --scan --pattern 'key:*' | xargs -n 1000 redis-cli DEL
   ```
7. 在 issue 或运行手册记录演练日期、触发时间与通知结果。

> `redis-benchmark` 的 key 形如 `key:<rand>`，清理前先 `--scan --pattern 'key:*'` 确认不会误删业务 key。`REDISCLI_AUTH` 只避免密码出现在 `redis-cli` 参数里；非 staging 环境不要执行第 3 步。

## 指标清单

API 常用指标（完整列表与操作日志语义见 [可观测性指南](../../docs/guides/observability.md)）：

| 指标 | 来源 | 用途 |
| --- | --- | --- |
| `http_requests_total` / `http_request_duration_seconds_bucket` | HTTP 中间件 | 请求速率、状态码、5xx 比例、P50/P95/P99 |
| `http_throttler_fallback_active` / `_requests` / `_entries` | 限流守卫 | Redis 限流存储降级状态与请求计数 |
| `http_throttled_requests_total{route}` | 限流守卫 | 按路由模板（未匹配为 `unmatched`）统计的 429 累计数，定位被限流来源 |
| `operation_log_*` / `login_log_*` | 日志投递器 | 成功、重试、死信、丢失、pending 与 spool |
| `log_archive_conflict_total` | Redis 归档冲突计数 | 主键冲突告警 |
| `db_pool_connections_*` | Prisma `$metrics` | 使用中、可用、等待连接 |
| `process_start_time_seconds` | prom-client 默认指标 | 日志归档 Cron 规则的启动观察窗 |

429 来源路由示例：`topk(10, sum by (route) (increase(http_throttled_requests_total[5m])))`；
整体限流率：`sum(rate(http_throttled_requests_total[5m])) / sum(rate(http_requests_total[5m]))`。

Redis 指标：

| 指标 | 来源 | 用途 |
| --- | --- | --- |
| `redis_up` | 连通性 | 区分 Redis 故障与指标未采集 |
| `redis_memory_used_bytes` / `redis_memory_max_bytes` / `redis_memory_used_ratio` | `INFO memory` | 内存水位与 80% 告警 |
| `redis_memory_rss_bytes` / `redis_memory_peak_bytes` / `redis_memory_fragmentation_ratio` | `INFO memory` | cgroup 压力与碎片 |
| `redis_connected_clients` / `redis_rejected_connections_total` | `INFO clients/stats` | maxclients 与 fd 问题 |
| `redis_evicted_keys_total` | `INFO stats` | 策略被改成可淘汰时报警 |
| `redis_error_replies_total` / `redis_oom_errors_total` | `INFO stats/errorstats` | 命令错误与 OOM 写失败 |
| `redis_slowlog_length` | `SLOWLOG LEN` | 慢命令积累（详情用 `SLOWLOG GET`） |
| `redis_aof_rewrite_in_progress` / `redis_aof_last_cow_size_bytes` / `redis_rdb_last_cow_size_bytes` | `INFO persistence` | fork/COW 与重写风险 |
| `redis_aof_last_write_status` / `redis_rdb_last_bgsave_status` | `INFO persistence` | 持久化失败 |
| `uniplate_db_backup_last_success_timestamp_seconds` / `uniplate_db_backup_last_attempt_success` | node_exporter textfile | 备份 Cron 新鲜度与最近结果 |

`noeviction` 下各用途的降级行为、阈值依据与人工排查命令见 [`docs/database/operations-runbook.md`](../../docs/database/operations-runbook.md) 的「Redis 运行指标、告警与降级」一节。

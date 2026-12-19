# Redis 监控资产

Redis 没有单独的 exporter：admin-api 的 `GET /metrics` 已经连在同一个 Redis 上，
抓取时读取 `INFO` 与 `SLOWLOG LEN` 并转成 Prometheus Gauge（实现见
`apps/admin-api/src/metrics/redis-info.ts`）。这样不用再部署一个需要持有
Redis 密码的 sidecar，指标也与 API 实例的抓取目标一致。

> 多副本部署时每个 admin-api 副本都会抓一次 Redis，指标值相同但 `instance`
> 标签不同。告警用 `max by (...)` 或直接按序列去重，不要对内存水位求和。

## 先决条件

- admin-api 设置 `METRICS_ENABLED=true` 和 `METRICS_TOKEN`（`/metrics` 用
  `Authorization: Bearer` 保护，未配置 Token 时拒绝访问）。
- Prometheus 能访问 admin-api 端口，并能读取该 Token。

## Prometheus 抓取

```yaml
scrape_configs:
  - job_name: uniplate-api
    metrics_path: /metrics
    authorization:
      type: Bearer
      credentials_file: /etc/prometheus/uniplate-metrics-token
    static_configs:
      - targets: ["admin-api:8080"]
```

## 告警规则

把 `prometheus/redis-alerts.yml` 放到 Prometheus 的规则目录并加入
`prometheus.yml`：

```yaml
rule_files:
  - /etc/prometheus/rules/redis-alerts.yml
```

Alertmanager 路由示例（按需改接收器）：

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

阈值：

| 告警                  | 阈值                         | 理由                                                         |
| --------------------- | ---------------------------- | ------------------------------------------------------------ |
| `RedisMemoryHigh`     | 水位 > 80%，持续 5 分钟      | `noeviction` 到 100% 才写失败，但客户端缓冲与碎片可能更早撞 cgroup |
| `RedisMemoryCritical` | 水位 > 95%，持续 2 分钟      | 离 OOM 写失败只差最后一点内存                                |
| `RedisOomErrors`      | 5 分钟内有 OOM 增量          | 已经在丢写：锁、限流、黑名单同时降级                         |
| `RedisDown`           | `redis_up == 0`，持续 2 分钟 | 应用侧所有 Redis 用途降级                                    |
| `RedisForkCowHigh`    | 单次 COW > 128MB             | 持久化默认关闭时应恒为 0；重新开启后 COW 叠加 used_memory 会 OOM-kill |
| `RedisSlowlogGrowing` | 15 分钟新增 > 10 条          | 默认慢日志阈值 10ms，持续增长说明有慢命令                    |

## Grafana 面板

导入 `grafana/redis-dashboard.json`，在导入页选择 Prometheus 数据源即可。面板
包含内存水位、内存构成、OOM/错误/拒绝连接速率、碎片率、fork/COW、慢日志和
AOF 重写状态。持久化默认关闭（见运行手册的「Redis 部署姿态」），fork/COW 与
AOF 面板应恒为 0，保留它们只是为了重新开启持久化时可直接复用。

## 80% 水位告警演练

只在 staging / 本地实例做，**不要在生产 Redis 上演练**。演练会主动制造 OOM。

1. 确认 Prometheus 已抓取到 `redis_up 1`，且告警规则已加载。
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
5. 在 Prometheus 确认 `redis_memory_used_ratio > 0.8`，等待 `for: 5m` 后
   `RedisMemoryHigh` 变为 firing，并确认 Alertmanager 收到通知。
6. 继续写一点直到出现 OOM（可选，用于验证 `RedisOomErrors`），然后恢复
   上限并清理演练 key：
   ```bash
   redis-cli CONFIG SET maxmemory 256mb
   redis-cli --scan --pattern 'key:*' | xargs -n 1000 redis-cli DEL
   ```
7. 在 issue 或运行手册记录演练日期、触发时间与通知结果。

> `redis-benchmark` 的 key 形如 `key:<rand>`，清理前先 `--scan --pattern 'key:*'`
> 确认不会误删业务 key。`REDISCLI_AUTH` 只避免密码出现在 `redis-cli` 参数里；
> 非 staging 环境不要执行第 3 步。

## 指标清单

| 指标                                                                                                | 来源                    | 用途                               |
| --------------------------------------------------------------------------------------------------- | ----------------------- | ---------------------------------- |
| `redis_up`                                                                                          | 连通性                  | 区分「Redis 故障」与「指标未采集」 |
| `redis_memory_used_bytes` / `redis_memory_max_bytes` / `redis_memory_used_ratio`                    | `INFO memory`           | 内存水位与 80% 告警                |
| `redis_memory_rss_bytes` / `redis_memory_peak_bytes` / `redis_memory_fragmentation_ratio`           | `INFO memory`           | cgroup 压力与碎片                  |
| `redis_connected_clients` / `redis_rejected_connections_total`                                      | `INFO clients/stats`    | maxclients 与 fd 问题              |
| `redis_evicted_keys_total`                                                                          | `INFO stats`            | 策略被改成可淘汰时报警             |
| `redis_error_replies_total` / `redis_oom_errors_total`                                              | `INFO stats/errorstats` | 命令错误与 OOM 写失败              |
| `redis_slowlog_length`                                                                              | `SLOWLOG LEN`           | 慢命令积累（详情用 `SLOWLOG GET`） |
| `redis_aof_rewrite_in_progress` / `redis_aof_last_cow_size_bytes` / `redis_rdb_last_cow_size_bytes` | `INFO persistence`      | fork/COW 与重写风险                |
| `redis_aof_last_write_status` / `redis_rdb_last_bgsave_status`                                      | `INFO persistence`      | 持久化失败                         |

`noeviction` 下各用途的降级行为、阈值依据与人工排查命令见
`docs/database/operations-runbook.md` 的「Redis 运行指标、告警与降级」一节。

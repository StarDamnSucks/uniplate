# Uniplate 集中日志采集参考资产

本目录提供可选的集中日志方案（issue #363）：应用继续把结构化 JSON 写到 stdout，由 Docker 日志驱动或采集代理转发到 Loki / 云日志。和 [`docker/monitoring`](../monitoring/README.md) 一样，这些组件**不随应用默认启动**，按需接入。

## 现状与目标

- admin-api 用 pino 输出单行 JSON（含 `level`、`time`、`msg`、`context`、HTTP `req` 摘要、`trace_id`/`span_id` 等）。
- 默认只有 Docker `json-file` 驱动（`max-size: 10m`、`max-file: 3`）轮转，跨容器、跨重启无法检索，只能 `docker logs`。
- 接入集中采集后，可以按 `container`、时间、`requestId`、慢查询耗时等字段检索多个实例的历史日志。

## 日志字段约定

应用日志是唯一契约，采集组件只做转发和打标签，不改写内容：

| 字段 | 来源 | 用途 |
| --- | --- | --- |
| `level` / `time` / `msg` / `context` | pino / Nest Logger | 级别、时间戳、消息与来源类 |
| `req.id` | `RequestIdMiddleware`（等于响应头 `X-Request-Id`） | HTTP 访问日志的请求标识 |
| `requestId` | 慢查询日志的顶层字段 | 直接按请求过滤慢查询，无需解析嵌套 |
| `durationMs` / `thresholdMs` / `target` / `query` | 慢查询日志 | 引擎耗时、阈值、数据源与 SQL 模板（不含参数值） |
| `trace_id` / `span_id` | OpenTelemetry（启用追踪时） | 与链路追踪互查 |
| `job_run_id` | 后台任务 | 定时任务/异步作业的单次运行标识 |
| `service` | pino `customProps` | 固定为 `admin-api` |

采集侧建议只给容器、主机、流等**低基数**字段建 Loki 标签；`requestId`、`userId`、SQL 文本等高基数字段留在 JSON 正文里，用 `| json` 查询时临时提取，避免标签基数爆炸。

## 方案一：本机 Docker + Loki（本目录提供配置）

适合单机 Docker 部署（开发、staging、小规模生产）。Promtail 已停止维护（EOL），这里使用 Grafana 官方继任者 Grafana Alloy；已有 Promtail 的部署方可以把相同的标签规则迁移过来。数据流：

```text
应用 stdout/stderr → Docker json-file → Grafana Alloy → Loki → Grafana
```

| 文件 | 用途 |
| --- | --- |
| [`../../docker-compose.logging.yml`](../../docker-compose.logging.yml) | 可选的 Loki + Alloy 栈，镜像按 digest 固定 |
| [`loki-config.yml`](loki-config.yml) | Loki 单机配置：文件系统存储、7 天保留、关闭匿名统计 |
| [`alloy.alloy`](alloy.alloy) | Alloy 通过 Docker socket 发现容器并推送日志到 Loki |

启动：

```bash
docker compose -f docker-compose.logging.yml up -d
curl -s http://127.0.0.1:3100/ready   # 期望 ready
```

- Loki 监听 `127.0.0.1:3100`，Alloy 管理界面在 `127.0.0.1:12345`（可查看组件状态与日志）。
- 在 Grafana 中添加 Loki 数据源：Grafana 与 Loki 同网络时填 `http://loki:3100`，在宿主机运行时填 `http://127.0.0.1:3100`。
- 应用容器不需要改动；Alloy 通过 `/var/run/docker.sock` 读取所有容器的 stdout/stderr。
- 默认标签：`container`（容器名）、`service_name`（Alloy 自动补齐的容器名）、`stream`（stdout/stderr）、`host`、`source="docker"`；Loki 还会根据内容自动加 `detected_level`。只采集本项目容器时，取消 [`alloy.alloy`](alloy.alloy) 中 `keep` 规则的注释。
- **首次启动会重放已有容器日志**：早于保留期（默认 7 天）的条目会被 Loki 以 `timestamp too old` 拒绝并在 Alloy 日志里报错，这是保留策略生效，不是采集失败。历史日志确实需要时，调大 `limits_config.reject_old_samples_max_age` 或临时关闭 `reject_old_samples`，并同步评估磁盘占用。

常用 LogQL 查询：

```logql
# 某个容器的全部日志
{container="uniplate-api"}

# 按原始请求 ID 检索（访问日志与慢查询消息里都有）
{container="uniplate-api"} |= "0f7c2a1e-8a7d-4c1e-9f05-2f1a3b4c5d6e"

# 只看慢查询，并按结构化字段过滤
{container="uniplate-api"} | json | msg="慢查询"
{container="uniplate-api"} | json | durationMs > 500
{container="uniplate-api"} | json | requestId="0f7c2a1e-8a7d-4c1e-9f05-2f1a3b4c5d6e"

# 只看 error 级别
{container="uniplate-api"} | json | level=50
```

保留与容量：

- 默认保留 7 天（`limits_config.retention_period` + compactor），按磁盘调整；Loki 压缩后的实际占用远小于原始日志量。
- Loki 数据在命名卷 `loki_data` 中；清理前先确认已不需要历史日志。
- Docker `json-file` 仍然按 10m×3 轮转：Alloy 停机时间超过轮转窗口会丢日志。需要更强保证时，调大 API 服务的 `logging.options.max-size`/`max-file`，或改用 `local` 日志驱动并单独管理容量。

## 方案二：云日志 / 已有日志平台

应用侧无需改动，在 Docker daemon 或采集代理上接入即可：

- **Docker 日志驱动直送**：例如 `awslogs`、`gcplogs`、`azure-file`。在 `/etc/docker/daemon.json` 或 compose 的 `logging.driver` 配置，示例（AWS）：

  ```json
  {
    "log-driver": "awslogs",
    "log-opts": {
      "awslogs-region": "ap-east-1",
      "awslogs-group": "/uniplate/api",
      "awslogs-stream": "api"
    }
  }
  ```

  注意各驱动的字段能力不同；需要按 `requestId` 检索时确认平台会解析 JSON 而不是只存原始文本。
- **采集代理**：Fluent Bit、Vector、OpenTelemetry Collector 或云厂商 agent 读取容器日志后转发到 Elasticsearch / ClickHouse / 云日志服务；字段约定同上。
- **Kubernetes**：用 DaemonSet 采集（Grafana Alloy、Fluent Bit、云厂商 agent），给 Pod 打 `app`、`namespace` 等低基数标签；不要把 `requestId` 做成标签。

无论用哪种后端，都建议：

1. 保留 JSON 原文，检索时再解析，避免采集端丢字段。
2. 设置保留期与容量告警，日志里可能含用户名、IP 等个人信息。
3. 只在内网或受控入口暴露查询界面；Loki/Elasticsearch 默认没有认证。
4. 多实例部署时给每条日志带上实例标签（`host` / `container` / `pod`），否则无法区分副本。

## 安全与隐私

- 挂载 `/var/run/docker.sock` 等价于宿主机 root 权限；Alloy 只应运行在受控主机上，socket 只读挂载并不能降低这一风险。
- 应用已对认证头、Cookie、查询串和敏感字段做脱敏（见根 [README](../../README.md) 的隐私说明），但日志平台仍应按敏感数据对待，限制访问并设置保留期。
- 不要把 Loki 的 3100 端口或 Alloy 的 12345 端口暴露到公网。

## 排障

| 现象 | 排查 |
| --- | --- |
| Loki 里没有日志 | 打开 Alloy 界面确认 `loki.source.docker` 组件有 target；检查 socket 权限、Loki `/ready` 与网络 |
| Alloy 报 `timestamp too old` | 首次启动重放了超过保留期的历史日志；属预期，见上文说明 |
| 只有部分容器 | `discovery.docker` 只发现运行中的容器；重启过的容器需确认 Alloy 仍能 tail 新文件 |
| 磁盘持续增长 | 检查 `limits_config.retention_period`、compactor 是否正常运行、卷容量 |
| 查询很慢 | 缩短时间范围、先按 `container` 过滤；避免对全量日志做正则 |
| 日志缺段 | Docker 轮转窗口内 Alloy 未运行，或采集代理积压；见上文容量说明 |

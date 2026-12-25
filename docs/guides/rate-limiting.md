# 限流口径与每用户预算

限流由 `@nestjs/throttler` 执行、Redis 存储（key 前缀 `throttle:`）。**计数桶是「路由 × tracker」**：每个控制器方法独立计数（同一方法的别名路径如 `/health` 与 `/health/ready` 共用一个桶），不同接口之间不共享配额；60 秒固定窗口从该桶第一条请求开始计时，超过上限当次即返回 429，并按默认 `blockDuration = ttl` 封禁该桶 60 秒（429 响应带 `Retry-After`，正常响应带 `X-RateLimit-*`）。

- **tracker 策略**：请求携带**验签通过的 Access Token**（HS256 签名、issuer/audience/有效期均合法，且不是 Refresh Token）时按 `user:<userId>` 计数；匿名请求（登录、刷新、健康检查、公开接口）以及 Token 缺失/无效/过期时按 `ip:<客户端 IP>` 计数。判定由 `ThrottlerIdentityService` 在限流守卫内完成，只做本地验签，不查 Redis/DB、不写 `req.user`；伪造或篡改 `sub` 的 Token 会退回 IP 桶，不能占用他人配额。限流守卫仍在 JWT 守卫之前（先限流再验签）。
- **IP 口径**：只使用 Express 的 `req.ip`（由 `TRUST_PROXY` 决定是否采信受信代理链的 `X-Forwarded-For`，不直接读请求头），IPv4 原样、IPv6 按 `/64` 前缀合并。`TRUST_PROXY` 生产禁止 `true`：单层 Nginx 设 `1`；`网关 → Nginx → API` 两层设 `2` 或列受信 IP/CIDR；不配置时匿名请求会把 nginx 自身 IP 当客户端，所有匿名用户共用一个桶。`TRUST_PROXY=1` 依赖 API 只被紧邻的 nginx 访问（compose 默认只绑 `127.0.0.1`），否则直连方可以伪造 `X-Forwarded-For`；自检：`TRUST_PROXY=false` 时带伪造 `X-Forwarded-For` 直连 API 不应改变桶，经 nginx 后应按网关还原出的真实客户端 IP 计数。
- **每用户每分钟预算**：登录用户默认每个接口 100 次/分钟（每个桶独立，全站总量为所访问接口限额之和）；匿名用户同一接口同样是 100 次/分钟/IP。关键接口更严：

| 范围 | 上限（次/分钟/桶） |
| --- | --- |
| `POST /auth/login` | 5（只能按 IP） |
| `POST /auth/refresh` | 30（只能按 IP） |
| `POST /auth/logout` | 10 |
| `GET /auth/me` | 60 |
| 改密 `POST /auth/change-password`、导出个人数据、注销账号 | 5 |
| `POST /auth/unlock` | 10 |
| 操作日志的列表与详情、登录日志的列表 | 30 |
| 日志批量清理 / 单条删除 | 5 / 10 |
| 日志清理任务轮询 `GET /sys-logs/cleanup-tasks/:taskId` | 120 |
| 日志与用户的敏感字段查询 | 60 |
| 用户更新 `PATCH /sys-users/:id` | 30 |
| 用户新建、批量改状态、改密、批量/单条删除 | 10 |
| 部门 / 菜单 / 功能开关的写操作 | 10 |
| 角色写操作 / 菜单授权 / 部门授权 | 10 / 10 / 20 |
| 健康检查 `GET /health/live`、`GET /health/ready`（`/health` 别名同桶） | 120（按 IP） |
| 其余未单独声明的接口（列表、树、选项、`/sys-feature-flags/evaluate` 等） | 100（默认） |

- **多用户共享出口的影响**：带 Access Token 的业务请求已按 userId 隔离，同一办公室 NAT 下不同用户不再互挤默认 100/min 或日志查询 30/min；但匿名接口（`login` 5/min/IP、`refresh` 30/min/IP、`logout` 无 Token 时 10/min/IP）与健康探针仍按 IP 合并。登录/刷新限流是防爆破基线，不要为了 NAT 方便调高；共享出口需要更高登录预算时，让网关传递真实客户端 IP（正确配置 `TRUST_PROXY`）使每个终端落到各自的 IP 桶。
- **指标**：`http_throttled_requests_total{route}` 在守卫每次返回 429 时递增，`route` 取 Express 路由模板（含 `:id` 占位，未匹配为 `unmatched`，Redis 正常与进程内兜底两条路径都计入），可直接定位被限流的来源路由；原有 `http_requests_total{route,status="429"}` 同样可按路由聚合。Redis 降级状态仍看 `http_throttler_fallback_active` / `_requests` / `_entries`。
- **压测**：k6 的 `http_rate_limited` 速率单独设阈值（`rate<0.001`，stress/spike 为 `<0.05`），延迟阈值只统计 `expected_response:true` 的响应，429 不会被当成快速响应稀释 p95/p99；压测环境用 `THROTTLE_ENABLED=false` 时该指标应为 0，详见 [tests/performance/README.md](../../tests/performance/README.md)。

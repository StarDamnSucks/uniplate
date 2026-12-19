# 安全策略

## 支持的版本

仅最新 `main` 分支接受安全修复。

## 报告漏洞

请**不要**通过公开 issue 报告安全问题。请使用 GitHub 的私密漏洞报告：

<https://github.com/StarDamnSucks/uniplate/security/advisories/new>

（仓库 **Security** 标签页 → **Report a vulnerability**）

报告中请尽量包含：

- 受影响的版本或提交
- 复现步骤（最小可行示例）
- 影响评估（越权、数据泄露、DoS 等）
- 如有，可附修复建议

我们会在 7 天内确认收到并跟进。修复发布后会通过 Security Advisory 公开，并致谢报告者（除非你要求匿名）。

## 安全相关配置

部署时请特别注意：

- `JWT_SECRET` 必须是至少 32 位的随机串，禁止使用示例值。
- 生产环境必须通过 HTTPS 访问并启用 HSTS：认证 Cookie 使用 `__Host-` 前缀
  （Secure + Path=/ + 无 Domain），明文 HTTP 下浏览器不会保存或发送它们；
  生产构建的页面在明文 HTTP 下会自动跳转 HTTPS。`X-Forwarded-Proto` 只用于
  展示/日志，不作为 Cookie Secure 的判断依据，网关仍应覆盖而不是透传该头。
- `TRUST_PROXY` 不能在生产环境设为 `true`；启用 `ADMIN_IP_ALLOWLIST` 时必须配置可校验的来源。
- `CORS_ORIGIN` 必须等于浏览器实际访问的来源（含 scheme），且不能使用 `*`（认证依赖 credentials）。
- `METRICS_ENABLED=true` 时生产环境必须配置 `METRICS_TOKEN`。
- Redis 生产环境必须设置密码；数据库连接使用最小权限角色（`MIGRATOR_DATABASE_URL` / `APP_DATABASE_URL`）。
- 默认开发管理员 `admin` / `admin123` 严禁用于生产；生产 seed 必须设置 `SEED_ADMIN_PASSWORD`。

## 认证链路上的 Redis 边界

认证的权威状态在 PostgreSQL（`sys_user.refresh_token_hash`、`auth_version`、`status`、
`must_change_password`）与 JWT 本身的签名 / 类型 / 过期校验；Redis 只保存辅助状态，
某个认证 key 的存在或缺失不会改变凭据本身的有效性。运维层面的降级行为见
[`docs/database/operations-runbook.md`](docs/database/operations-runbook.md)。

| Key | 用途 | Redis 故障或缺失时 | 最大暴露窗口 |
| --- | --- | --- | --- |
| `auth:blacklist:{sha256(AT)}` | 登出后立即拒绝 Access Token（纵深防御） | 跳过检查并告警；标准登出 / 改密仍由数据库 `auth_version` 拒绝旧 AT | 标准路径只剩状态缓存失效失败时的 ≤30 秒旧值；仅写黑名单、未递增 `auth_version` 的窄路径 ≤ Access Token 剩余寿命（≤15 分钟） |
| `auth:rt:{userId}` | 当前 Refresh Token 的 `jti` 记账（Rotation 快路径 / 漂移重建，不是安全必需） | 缺失按当前 `jti` 重建；漂移时回查数据库后重建或拒绝；不可用跳过 | 无凭据接受窗口：旧 RT 仍被数据库 hash 拒绝，并发刷新由条件 UPDATE 保证只有一个成功 |
| `auth:rt:fam:{userId}` | 当前 token family，用于对「JWT 合法但 hash 不匹配」的旧 Token 做复用归因 | 缺失或读取失败按复用处理（fail-closed） | 无安全缺口；最坏是一次误吊销 / 强制重新登录 |
| `csrf:{userId}:{jti}` | 服务端 CSRF Token 副本（纵深防御） | 缺失或不可用时退回 Cookie / Header double-submit | 无独立防线缺口（见下） |

单会话策略下，数据库哈希已经能拒绝旧 Refresh Token；并发刷新由「仅当旧 hash 仍匹配才
更新」的条件 UPDATE 串行化，至多一个请求成功。`auth:rt` 的 `jti` 比较不承担防重放 /
防并发，只是 Rotation 快路径与漂移重建；`auth:rt:fam` 才决定一个 hash 已不匹配的旧
Token 是否吊销当前会话（当前 family 的旧 Token → 吊销并告警；已被新登录取代的旧
family → 只拒绝，避免旧 Token 变成踢人工具）。

**结论：删除 `csrf:*` 服务端副本。** 保留 Cookie / Header double-submit、登录 / 刷新的
`Origin` 白名单、`SameSite=Lax` 与生产 `__Host-` Cookie。同源 XSS 本来就能读取非
HttpOnly 的 CSRF Cookie 并把同样的值放进请求头，服务端副本拦不住它；跨站请求则已被
`SameSite=Lax`、`Origin` 与 CORS 拦截。该副本在 Redis 缺失 / 不可用时还会直接放行，
不是可依赖的强制校验，却为每次刷新增加 Redis 往返、7 天 TTL key 与清理路径。实际
移除与遗留 key 的自然过期（≤7 天）另行跟踪；在代码清理前行为保持不变。

## 范围说明

以下情况通常不属于安全漏洞：依赖的已知问题（除非在本项目中有可利用路径）、需要已登录高权限账号才能触发的行为、缺少“最佳实践”带来的低风险问题（欢迎以普通 issue 提出改进建议）。

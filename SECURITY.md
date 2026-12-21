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

## 历史凭据披露与处置记录

### 公开仓库仍保留含开发凭据的 PR 引用（2026-12）

2026-12-03 的历史重写已从 `main` 可达历史中移除早期提交里的开发环境配置文件
（`apps/admin-api/.env`、`packages/db/.env`），但 GitHub 的 PR 引用不受强推影响。
截至 2026-12-19，`refs/pull/1/head`（`7f6cfc9`）与 `refs/pull/2/head`
（`da13329`）仍然存在，并可沿提交历史读取上述文件，公开仓库的任何人都能访问。
这些文件包含本机开发数据库连接串（`localhost` 的默认开发凭据）与弱 `JWT_SECRET`
占位值；本文不再复述具体值。**请把这两个值视为已泄露，禁止在任何环境复用。**

GitHub 没有删除已关闭/已合并 PR 引用的官方接口。当前决定是保留仓库、issue 与
PR 讨论，不删库重建；因此 PR 引用会继续存在，属于已接受的历史暴露。若威胁模型
要求彻底移除，只能联系 GitHub Support 或删库重建，届时另行评估。

**轮换要求**：任何环境只要可能使用过上述历史 `JWT_SECRET` 或数据库口令（无论
本地、测试、预发或生产），都必须更换两者，仅更换其中一个不算完成。更换
`JWT_SECRET` 后，此前签发的 access token 与 refresh token 均失效，无需再逐个清理
会话；数据库口令则必须同时更新数据库角色与所有连接串，并确认旧口令不再可用。

**轮换记录**（截至 2026-12-19）：

| 范围 | 历史 `JWT_SECRET` | 历史数据库口令 | 状态 |
| --- | --- | --- | --- |
| 所有可能使用过的环境 | 已轮换（2026-12-19 确认） | 已轮换（2026-12-19 确认） | **环境所有者确认完成** |

2026-12-19：环境所有者确认所有可能使用过的环境均已完成上述两项轮换；本文不记录
新密钥值。

**本地清理记录（2026-12-19）**：维护者本机已删除 `legacy-main` 以及同样保留旧历史的
`snapshot-before-reinit` 分支，并清理旧 reflog 与不可达 git 对象；已核对不存在
2026-12-03 设计文档所列的本地历史备份 bundle 与镜像。上述清理不影响远端 PR ref；
公开暴露仍需以上述轮换与披露来缓解。

## 自动化安全扫描与依赖告警

以下能力来自 GitHub 仓库设置（不是代码），截至 2026-12-21 的状态：

| 能力 | 状态 | 作用 |
| --- | --- | --- |
| Dependabot alerts | 已启用 | 依赖命中 GitHub Advisory 时在 **Security** 页告警 |
| Dependabot security updates | 已启用 | 为存在漏洞的依赖自动创建修复 PR；常规版本更新仍由 `.github/dependabot.yml` 每周检查 npm / github-actions / docker |
| CodeQL（默认设置） | 已启用 | 对 JavaScript/TypeScript 与 Actions 工作流做静态分析，结果见 **Security → Code scanning**；它不是分支保护的必需检查，不阻塞合并 |
| Secret scanning + push protection | 已启用 | 推送时拦截已知凭据；CI 另有 gitleaks 扫描 |

`actions/dependency-review-action` **暂未接入**：仓库的 Dependency Graph 已可用，但它的
PR 增量审查与 `pnpm audit --audit-level high` 门禁重叠（后者覆盖全部 workspace 的生产与
开发依赖），当前也没有许可证合规要求；每多一个 Action 就多一份 SHA 固定与升级维护。
若将来需要许可证白名单，或只对 PR 新增依赖做拦截与评论，再接入。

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

## 密码策略

- **设置密码时**（创建用户、管理员重置、用户修改密码）：至少 8 位，必须同时包含字母和数字，拒绝常见弱口令；最长 128 字符 / 72 字节（bcrypt 上限）。
- **登录不套用上述策略**：只校验非空与长度上限。bcrypt 哈希无法反查历史口令长度，登录若强制 8 位下限会锁死 6-7 位的历史账号；强度校验应在设置密码时完成，认证阶段不做策略判断。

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

单会话策略下，数据库哈希已经能拒绝旧 Refresh Token；并发刷新由「仅当旧 hash 仍匹配才
更新」的条件 UPDATE 串行化，至多一个请求成功。`auth:rt` 的 `jti` 比较不承担防重放 /
防并发，只是 Rotation 快路径与漂移重建；`auth:rt:fam` 才决定一个 hash 已不匹配的旧
Token 是否吊销当前会话（当前 family 的旧 Token → 吊销并告警；已被新登录取代的旧
family → 只拒绝，避免旧 Token 变成踢人工具）。

**CSRF 防护不保存服务端副本。** 使用 Cookie / Header double-submit、登录 / 刷新 /
登出的 `Origin` 白名单、`SameSite=Lax` 与生产 `__Host-` Cookie。同源 XSS 本来就能读取非
HttpOnly 的 CSRF Cookie 并把同样的值放进请求头，服务端副本拦不住它；跨站请求则已被
`SameSite=Lax`、`Origin` 与 CORS 拦截。曾写入的遗留 `csrf:*` key 自带 7 天 TTL，
升级后不再读写，自然过期即可，无需迁移。

## 范围说明

以下情况通常不属于安全漏洞：依赖的已知问题（除非在本项目中有可利用路径）、需要已登录高权限账号才能触发的行为、缺少“最佳实践”带来的低风险问题（欢迎以普通 issue 提出改进建议）。

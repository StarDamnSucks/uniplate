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

## 范围说明

以下情况通常不属于安全漏洞：依赖的已知问题（除非在本项目中有可利用路径）、需要已登录高权限账号才能触发的行为、缺少“最佳实践”带来的低风险问题（欢迎以普通 issue 提出改进建议）。

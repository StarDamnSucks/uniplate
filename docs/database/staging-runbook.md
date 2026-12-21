# Staging 环境 Runbook

> 最后核对：2026-12-19。适用于预发/验收环境；不新增部署编排，复用生产 compose。

## 1. 定义

**staging = `NODE_ENV=production` + `SWAGGER_ENABLED=true`**。

- 不新增 `NODE_ENV=staging`：`apps/admin-api/src/config/env.ts` 的枚举仍只有
  `development` / `test` / `production`，传入 `staging` 会在启动阶段校验失败。
- staging 保留全部生产校验与保护：JWT 密钥长度/熵/占位值校验、数据库占位口令拒绝、
  显式且非默认的 `REDIS_URL`、非回环且不带通配符的 `CORS_ORIGIN`、
  `TRUST_PROXY=true` 拒绝、Secure Cookie、限流、生产错误信息隐藏等。
- 与生产的必选差异是 `SWAGGER_ENABLED=true`：生产环境默认关闭 `/swagger`，
  staging 在明确配置后开启。`/swagger` 本身没有认证，必须由前置网关
  （VPN、网关 Basic Auth 或来源限制）保护，不能直接暴露到公网。
- 如启用错误聚合（`SENTRY_DSN`），额外设置 `SENTRY_ENVIRONMENT=staging`
  并在聚合平台按环境过滤；其余生产校验与保护不变。
- 复用 `docker-compose.prod.yml`，不创建 staging 专用 compose；`api` 与 `seed`
  服务固定 `NODE_ENV=production`，`api` 会把 `SWAGGER_ENABLED` 传入容器。

| 项目 | staging | production |
| --- | --- | --- |
| `NODE_ENV` | `production` | `production` |
| `SWAGGER_ENABLED` | `true` | 默认 `false`（按需显式开启） |
| compose 文件 | `docker-compose.prod.yml` | `docker-compose.prod.yml` |
| 变量文件 | `.env.staging`（模板 `.env.staging.example`） | `.env.prod`（模板 `.env.prod.example`） |
| 生产校验与安全保护 | 全部启用 | 全部启用 |

## 2. 隔离要求

staging 是生产级校验下的独立环境，禁止复用生产实例或凭据：

- 独立的 PostgreSQL 库/实例与 `uniplate_migrator` / `uniplate_app` 角色口令；
  独立 Redis 与 ACL 密码；独立的 `JWT_SECRET`、`POSTGRES_PASSWORD`、`REDIS_PASSWORD`、
  `REDIS_APP_PASSWORD`。
- 独立的访问域名、TLS 证书、`CORS_ORIGIN`（例如 `https://staging-admin.example.com`），
  不能使用回环地址，也不能使用生产域名。
- 独立的 Docker 宿主机或 Docker daemon。`docker-compose.prod.yml` 的四个本地构建镜像
  （`uniplate-admin-api` / `uniplate-admin-web` / `uniplate-admin-api-migrate` /
  `uniplate-admin-api-seed`）共用 `IMAGE_TAG`（未设置时回退 `latest`），在同一 daemon 上
  用同一 tag 为 staging 重建会覆盖生产镜像。优先独立 daemon；若共用 daemon，staging 必须用
  `<YYYYMMDD>-<短 SHA>` 形式的独立 `IMAGE_TAG` 与生产区分（见
  [release-runbook.md](./release-runbook.md)）；卷、网络、WAL 归档目录仍不得与生产共用。

## 3. 首次启动

```bash
# 以 600 权限创建 staging 变量文件，不要提交真实密钥
install -m 600 .env.staging.example .env.staging
```

编辑 `.env.staging`，至少完成以下替换（模板里的空值或 `change-me` 占位值会被
compose 或 API 的启动校验直接拒绝）：

1. `POSTGRES_PASSWORD`、`REDIS_PASSWORD`、`REDIS_APP_PASSWORD`：独立随机强口令。
   `REDIS_APP_PASSWORD` 只允许 `[A-Za-z0-9._~-]`，可用 `openssl rand -hex 32`。
2. `JWT_SECRET`：至少 32 位的高熵随机串（`openssl rand -base64 48`），不能包含
   `change-me` 等示例标记。
3. `APP_DATABASE_URL` 与 `MIGRATOR_DATABASE_URL`：分别使用 `uniplate_app` 与
   `uniplate_migrator`，口令与下面角色脚本设置的一致，不能保留 `change-me`。
4. `CORS_ORIGIN`：staging Web 的实际 `scheme+host(+port)`，不能是
   `localhost` / `127.0.0.1`；保留 `SWAGGER_ENABLED=true`。
5. 错误聚合（可选）：设置 `SENTRY_DSN`、`SENTRY_ENVIRONMENT=staging` 与
   `SENTRY_RELEASE`（commit SHA / 镜像 tag）；staging 与生产共用
   `NODE_ENV=production`，必须用 `SENTRY_ENVIRONMENT` 区分环境。

先只启动 PostgreSQL，沿用生产的最小权限角色模板创建数据库角色：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.staging up -d postgres

export MIGRATOR_PASSWORD='与 MIGRATOR_DATABASE_URL 中一致的强口令'
export APP_PASSWORD='与 APP_DATABASE_URL 中一致的强口令'
export AUDIT_PASSWORD='独立的只读审计强口令'
docker compose -f docker-compose.prod.yml --env-file .env.staging exec -T \
  -e MIGRATOR_PASSWORD="$MIGRATOR_PASSWORD" \
  -e APP_PASSWORD="$APP_PASSWORD" \
  -e AUDIT_PASSWORD="$AUDIT_PASSWORD" \
  postgres psql -U uniplate -d uniplate -v dbname=uniplate -f - \
  < scripts/setup-db-roles.sql
unset MIGRATOR_PASSWORD APP_PASSWORD AUDIT_PASSWORD
```

> 上面的 `-U uniplate -d uniplate` 对应模板默认的 `POSTGRES_USER` / `POSTGRES_DB`；
> 改过这两个变量时同步替换，`dbname` 必须等于实际库名。角色模板不会在角色已存在时
> 轮换口令，已有角色需先用 `ALTER ROLE ... PASSWORD` 对齐连接串。

启动整套服务并显式执行一次 seed：

```bash
# 首次 seed 前确认 .env.staging 中 SEED_ADMIN_PASSWORD 为强密码，
# 并临时设置 SEED_ALLOW_DESTRUCTIVE=true
docker compose -f docker-compose.prod.yml --env-file .env.staging up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.staging run --rm seed
```

seed 成功后把 `.env.staging` 中的 `SEED_ALLOW_DESTRUCTIVE` 改回 `false`，避免后续误执行；
不要把 `SEED_ADMIN_PASSWORD` 留空，非 development/test 环境缺少它时 seed 会直接失败。

## 4. 验收与排查

```bash
# API 健康检查（经 web 容器 nginx 的 /api/ 代理）
curl -fsS https://staging-admin.example.com/api/health

# 确认 staging 显式开启了 Swagger，预期返回 200
curl -fsS -o /dev/null -w '%{http_code}\n' \
  https://staging-admin.example.com/api/swagger/
```

- `/api/swagger/` 返回 404：检查 `.env.staging` 是否设置 `SWAGGER_ENABLED=true`，并确认
  compose 启动的是更新后的 `api-blue` / `api-green` 槽位（`docker compose ... up -d --build` 会重建两个槽位；日常变更用 `bash scripts/rolling-deploy.sh --env-file .env.staging` 逐个槽位滚动）。
- 启动即报环境变量校验失败：按错误字段核对本文件第 3 节；常见原因是 `CORS_ORIGIN`
  仍为回环地址、`JWT_SECRET` 仍是占位值、`APP_DATABASE_URL` 仍含 `change-me`、
  `REDIS_URL` 被误改回默认值，或把 `NODE_ENV` 写成了 `staging`。
- `TRUST_PROXY` 保持 `1`（默认链路为外部网关 → nginx → API）或按实际拓扑写明确的
  跳数/IP/CIDR；生产与 staging 都不允许 `TRUST_PROXY=true`。若启用
  `ADMIN_IP_ALLOWLIST`，按 `.env.prod.example` 的说明改为具体 IP/CIDR 或命名预设，
  不能只写跳数。
- staging 验证通过后发布到 production 时，使用 `.env.prod` 且将 `SWAGGER_ENABLED`
  保持为 `false`（或按生产需要显式开启），不要复制 `.env.staging` 到生产。

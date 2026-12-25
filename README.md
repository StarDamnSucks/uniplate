# Uniplate Admin

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

基于 NestJS + React 的后台管理系统模板：内置 RBAC、数据权限、审计日志、软删除与可测试的工程结构，开箱即可二次开发。

## 界面预览

| 登录 | 工作台 |
| --- | --- |
| ![登录页](assets/login.png) | ![工作台](assets/dashboard.png) |

## 目录

- [特性](#特性)
- [技术栈](#技术栈)
- [目录结构](#目录结构)
- [架构概览](#架构概览)
- [快速开始](#快速开始)
- [配置说明](#配置说明)
- [API 文档](#api-文档)
- [测试](#测试)
- [开发约定](#开发约定)
- [部署与运维](#部署与运维)
- [隐私与第三方请求](#隐私与第三方请求)
- [文档索引](#文档索引)
- [已知限制](#已知限制)
- [贡献与许可](#贡献与许可)

## 特性

- **后台模块**：登录与个人中心、系统用户、角色、菜单、部门、操作日志、登录日志、运行时功能开关。
- **RBAC 权限模型**：菜单 / 按钮级权限标识，角色可分配菜单与数据权限，接口按权限码鉴权。
- **数据权限（Data Scope）**：全部 / 自定义部门 / 本部门 / 本部门及以下 / 仅本人，5 级过滤自动注入查询。
- **双令牌认证**：15 分钟 access token + 7 天 refresh token（httpOnly Cookie）；单会话策略；refresh 走 CSRF double-submit。
- **审计与日志**：操作日志、登录日志，按天归档，在线表与归档表保留期均可配置。
- **软删除与审计字段**：Prisma 扩展自动填充 `deletedAt`、`creatorId` 等字段。
- **菜单树 / 部门树完整性**：数据库自指 CHECK、环检测、advisory lock 事务内写入。
- **缓存**：Redis + `CacheHelper`（分布式锁，Redis 故障自动降级数据库）。
- **功能开关**：支持用户 / 角色白名单与按百分比灰度的运行时 Feature Flag，见 [功能开关文档](docs/guides/feature-flags.md)。
- **接口幂等**：创建类接口可选支持 `Idempotency-Key`，Redis 去重并缓存首次成功响应。
- **前端工程**：React 19 + Vite + Tailwind CSS v4 + TanStack Table + react-hook-form / zod + Zustand。
- **测试体系**：Vitest 单元测试、Testcontainers 集成测试、Playwright E2E / 安全 / 性能 / 可访问性 / 视觉回归。
- **可部署**：Docker Compose（PostgreSQL、Redis、API、Web），数据库按最小权限拆分迁移 / 应用角色。

## 技术栈

| 层 | 技术 |
| --- | --- |
| 后端 | NestJS 11 · Prisma 6 · PostgreSQL 16 · Redis 7 |
| 前端 | React 19 · Vite 8 · Tailwind CSS v4 · TanStack Table · Zustand |
| 工程 | pnpm 11 · Turborepo 2 · TypeScript |
| 测试 | Vitest 4 · Testcontainers · Playwright |

## 目录结构

```text
apps/
  admin-api/        # HTTP 入口（NestJS，:8080）：controller、启动装配与测试
  admin-web/        # 管理端前端（React，:8081）
packages/
  contracts/        # 无依赖共享契约（如 Redis key）
  database/         # 数据库契约：Prisma schema / migrations / seed
  server-core/      # 平台层：PrismaService、Redis、通用守卫/拦截器/工具
  system-core/      # 业务层：Auth/RBAC + user/role/menu/dept/log/feature-flag 域
tests/
  e2e/              # 全栈 Playwright E2E
  security/         # 安全测试
  performance/      # 性能基准
  accessibility/    # 可访问性测试
  visual/           # 视觉回归（固定容器基线）
```

集成测试位于 `apps/admin-api/test/integration/`。数据库与运维 runbook 在 `docs/database/`，专项开发者指南在 `docs/guides/`。

## 架构概览

- **依赖方向**：`apps/admin-api` → `packages/system-core` → `packages/server-core`；`packages/contracts` 提供前后端与数据库脚本共享的零依赖契约，`packages/database` 管理 Prisma schema、SQL 迁移与 seed。
- **业务域划分**：`packages/system-core/src/` 按 `auth`、`rbac`、`user`、`role`、`menu`、`dept`、`log`、`feature-flag` 组织；`apps/admin-api/src/system/` 只放 HTTP controller 与模块装配。
- **接口约定**：成功响应统一 `{ code: 0, message: "ok", data }`，错误响应 `{ code, message, data: null }`；请求、响应与路径中的 BigInt ID 一律按字符串传递；前端请求统一经 `apps/admin-web/src/services/api.ts` 的 axios 实例。

## 快速开始

环境要求：Node.js >= 26 < 27（见 `.nvmrc`）、pnpm 11、Docker。

```bash
pnpm install
pnpm setup   # 补齐 env、启动 PostgreSQL/Redis、执行迁移、非生产环境 seed
pnpm dev     # 一个终端同时起 API（:8080）与 Web（:8081）
```

打开 <http://localhost:8081> 登录。`pnpm setup` 是幂等的：已存在的 env 文件不会被覆盖（只补齐 pgAdmin 的空值，供可选的 `pgadmin` profile 使用），重复执行也安全。只想启动数据库时用 `pnpm db:up`。

默认管理员：`admin` / `admin123`（仅供本地开发，首次登录后请立即修改；生产环境必须通过 `SEED_ADMIN_PASSWORD` 设置强密码）。

### 本地服务

| 服务 | 地址 | 默认凭据 |
| --- | --- | --- |
| PostgreSQL 16 | `localhost:5432` | `user` / `password`，库 `uniplate` |
| Redis 7 | `localhost:6379` | 无认证（生产强制密码 + 应用 ACL 用户，见运维 Runbook） |
| pgAdmin 4（可选 profile） | `localhost:5050` | 根目录 `.env` 的 `PGADMIN_DEFAULT_EMAIL` / `PGADMIN_DEFAULT_PASSWORD`；`pnpm setup` 会自动补齐空值，口令也可用 `openssl rand -hex 24` 生成 |

三个服务都只监听 `127.0.0.1`，宿主机端口可用 `POSTGRES_PORT` / `REDIS_PORT` / `PGADMIN_PORT` 覆盖。pgAdmin 4 位于 `pgadmin` profile，默认不启动；需要时设置好上述凭据后执行 `docker compose --profile pgadmin up -d`。绕过 `pnpm setup` 且凭据为空时，pgAdmin 容器会启动失败。

### 手动步骤

需要逐步控制或排错时，`pnpm setup` 等价于：

```bash
# 三个 env 文件均不入库，按住户原子权限创建后再收紧
install -m 600 apps/admin-api/.env.example apps/admin-api/.env
install -m 600 packages/database/.env.example packages/database/.env
install -m 600 .env.example .env
chmod 600 .env apps/admin-api/.env packages/database/.env
# 需要 pgAdmin 时设置根目录 .env 的 PGADMIN_DEFAULT_EMAIL / PGADMIN_DEFAULT_PASSWORD
# （口令可用 openssl rand -hex 24 生成；pnpm setup 会自动补齐空值）

docker compose up -d
pnpm -F @uniplate/database migrate
NODE_ENV=development SEED_ALLOW_DESTRUCTIVE=true pnpm -F @uniplate/database seed

pnpm dev:api   # 仅 API：http://localhost:8080，Swagger：http://localhost:8080/swagger
pnpm dev:web   # 仅 Web：http://localhost:8081
```

### 多个 worktree 并行开发

Compose 没有写死容器名：容器、网络与数据卷以 Compose 项目名隔离，默认项目名是工作目录名。多个 worktree 并行开发时，每个 worktree 需要独立的 `.env` 文件，并错开宿主机端口：

```bash
# 每个 worktree 根目录 .env 中按需设置
COMPOSE_PROJECT_NAME=uniplate-wt-b
POSTGRES_PORT=5433
REDIS_PORT=6380
PGADMIN_PORT=5051
```

同时让该 worktree 的 `apps/admin-api/.env` 与 `packages/database/.env` 指向同一组端口（如 `postgresql://user:password@localhost:5433/uniplate`、`redis://localhost:6380`）；E2E 用 `E2E_DATABASE_URL` / `E2E_REDIS_URL` 指向这组端口，避免多个 worktree 共用同一个测试库并互相重置。完整步骤见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 配置说明

以下环境变量模板均不入库真实 `.env`：

| 文件 | 用途 |
| --- | --- |
| [`.env.example`](.env.example) | 根目录 Compose 插值：端口、项目名与可选 pgAdmin 凭据 |
| [`apps/admin-api/.env.example`](apps/admin-api/.env.example) | API 运行配置：`NODE_ENV`、`DATABASE_URL`、`REDIS_URL`、`JWT_SECRET`、CORS、Cookie、Geo/错误聚合等 |
| [`packages/database/.env.example`](packages/database/.env.example) | Prisma CLI / migrate / seed 使用的 `DATABASE_URL` 与 `NODE_ENV` |
| [`.env.prod.example`](.env.prod.example) | 生产 Compose 配置：镜像 tag、数据库最小权限角色、Redis ACL、监控与备份 |
| [`.env.staging.example`](.env.staging.example) | Staging 配置（按生产运行，仅额外开启 Swagger） |

完整环境变量说明见 [docs/database/operations-runbook.md](docs/database/operations-runbook.md) 与 [docs/database/release-runbook.md](docs/database/release-runbook.md)。

## API 文档

API 启动后访问 Swagger：<http://localhost:8080/swagger>（`SWAGGER_ENABLED` 控制是否开放，生产默认关闭）。

仓库已提交可直接导入/分发的接口描述文件：

- [`api-swagger.json`](api-swagger.json)：OpenAPI schema
- [`api.postman_collection.json`](api.postman_collection.json)：Postman collection

修改 DTO / Controller 后执行：

```bash
pnpm gen:swagger   # 需已启动 PostgreSQL/Redis
pnpm gen:api-types
pnpm check:openapi
```

`pnpm check:api-types` 与 `pnpm check:openapi` 在 CI 的 `unit` 作业中校验契约漂移。

## 测试

| 目的 | 命令 |
| --- | --- |
| 平台层 / 业务层单测 | `pnpm -F @uniplate/server-core test` / `pnpm -F @uniplate/system-core test` |
| 数据库 seed 单测 | `pnpm -F @uniplate/database test` |
| API 单测 / 集成（Testcontainers，需 Docker） | `pnpm -F admin-api test` / `pnpm -F admin-api test:integration` |
| 前端测试 | `pnpm -F admin-web test` |
| 全栈 E2E / 冒烟 / 关键路径 | `pnpm test:e2e` / `pnpm test:e2e:smoke` / `pnpm test:e2e:critical` |
| E2E flaky 摘要 | `pnpm test:e2e:flaky`（在 `pnpm test:e2e` 后运行） |
| 安全 / 性能 / 可访问性 / 视觉回归 | `pnpm test:security` / `pnpm test:performance` / `pnpm test:accessibility` / `pnpm test:visual` |
| Web Vitals / k6 冒烟 | `pnpm test:web-vitals` / `pnpm test:perf:smoke`（更多 k6 场景见性能文档） |
| 结构 / 文档 / 迁移安全门禁 | `pnpm check:structure` / `pnpm check:docs` / `pnpm check:migrations` |
| 覆盖率门禁 | `pnpm test:api:cov && pnpm -F admin-api test:integration && pnpm test:web:cov && pnpm merge:coverage && pnpm check:coverage` |
| 变异测试（仅夜间报告） | `pnpm test:mutation`（或按包 `:server-core` / `:system-core` / `:admin-web`） |

E2E 首次运行前需 `pnpm test:e2e:setup` 创建独立测试库；之后每次运行会自动重置 / seed 测试库（不影响开发库）。若 Playwright 浏览器缺失（默认缓存不可写或只有其他版本），先执行 `pnpm test:e2e:install` 把浏览器安装到项目内 `playwright/.cache/ms-playwright`。E2E 清单与 flaky 口径见 [tests/e2e/README.md](tests/e2e/README.md)，k6 场景与基线见 [tests/performance/README.md](tests/performance/README.md)，变异测试见 [tests/mutation/README.md](tests/mutation/README.md)，视觉回归见 [tests/visual/README.md](tests/visual/README.md)。

## 开发约定

- **包边界**：依赖方向固定为 `admin-api → system-core → server-core`；跨包只从包根入口导入，禁止深路径导入。`packages/server-core/src/index.ts` 与 `packages/system-core/src/index.ts` 是对外唯一出口。
- **工作区导出**：`@uniplate/contracts`、`@uniplate/server-core`、`@uniplate/system-core` 采用源码级 workspace exports，不产出包级 `dist`。`pnpm build` 构建 `admin-api`（esbuild）、`admin-web`（Vite）与数据库 seed bundle（`packages/database/dist/seed.js`）。
- **提交与 CI**：提交规范、分支前缀、PR 标题校验、CI 作业与分支保护、覆盖率要求、包 exports / TypeScript / Turbo 缓存约定见 [CONTRIBUTING.md](CONTRIBUTING.md)。
- **安全**：安全配置基线、密码策略与漏洞报告方式见 [SECURITY.md](SECURITY.md)。
- **数据库**：schema 与迁移的分工、原生对象契约、大表索引操作见 [packages/database/README.md](packages/database/README.md) 与 [docs/database/migration-runbook.md](docs/database/migration-runbook.md)。

## 部署与运维

生产部署使用 `docker-compose.prod.yml`；完整的发布前检查、滚动发布 / 回滚与数据库流程见：

- [发布与回滚 Runbook](docs/database/release-runbook.md)
- [数据库迁移 Runbook](docs/database/migration-runbook.md)
- [运维 Runbook](docs/database/operations-runbook.md)

```bash
install -m 600 .env.prod.example .env.prod   # 修改数据库密码与 JWT_SECRET
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build

# 首次初始化时手动执行 seed（seed 服务属于 seed profile，不随 up 启动）
docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm seed
```

- `SEED_ADMIN_PASSWORD` 在生产环境必填；`SEED_ALLOW_DESTRUCTIVE` 默认 `false`，确认要初始化生产数据时才显式设为 `true`。
- API 采用 `api-blue` / `api-green` 双槽位滚动发布（`scripts/rolling-deploy.sh` / `pnpm deploy:rolling`），Web 由 Nginx 托管并反向代理 `/api/`；健康检查使用 `GET /health/live`（存活）与 `GET /health/ready`（依赖就绪）。
- 上线前请核对 [SECURITY.md](SECURITY.md) 的安全基线：强随机 `JWT_SECRET`、`CORS_ORIGIN` 不能为 `*`、`TRUST_PROXY` 生产不能为 `true`、Redis 密码与最小权限数据库角色等。
- 镜像 tag 约定、滚动重启零 5xx 验证（`pnpm check:rolling`）与旧镜像清理（`pnpm docker:prune`）见发布 Runbook；WAL/PITR、备份恢复与日志保留见运维 Runbook。

### Staging 环境

**staging = `NODE_ENV=production` + `SWAGGER_ENABLED=true`**。不新增 `NODE_ENV=staging` 枚举（API 会拒绝该值），直接复用 `docker-compose.prod.yml` 与全部生产校验 / 安全保护，仅在 staging 显式开启 `/swagger`；`/swagger` 无认证，必须由入口网关或内网访问控制保护。staging 的数据库、Redis、卷、密钥与访问域名必须与生产隔离。

```bash
install -m 600 .env.staging.example .env.staging
docker compose -f docker-compose.prod.yml --env-file .env.staging up -d --build
docker compose -f docker-compose.prod.yml --env-file .env.staging run --rm seed
```

完整步骤见 [docs/database/staging-runbook.md](docs/database/staging-runbook.md)。

### 监控与告警

`METRICS_ENABLED=true` 时 `GET /metrics` 暴露 Prometheus 指标（生产需配 `METRICS_TOKEN`）。监控资产完整接入步骤见 [docker/monitoring/README.md](docker/monitoring/README.md)，所有阈值均为起始值，需按实际流量与 SLO 调整：

- [Prometheus 抓取示例](docker/monitoring/prometheus/prometheus.yml) 与 [blackbox 健康探测配置](docker/monitoring/prometheus/blackbox.yml)
- 告警规则：[API / 健康检查 / 操作日志 / Cron](docker/monitoring/prometheus/api-alerts.yml)、[Redis](docker/monitoring/prometheus/redis-alerts.yml)、[数据库备份 Cron](docker/monitoring/prometheus/backup-alerts.yml)
- Grafana 面板：[Uniplate API 概览](docker/monitoring/grafana/uniplate-dashboard.json)、[Uniplate Redis](docker/monitoring/grafana/redis-dashboard.json)
- 集中日志采集（可选）：[Loki + Alloy 与云日志接入说明](docker/logging/README.md)

指标口径、Web Vitals、数据库可观测性、OpenTelemetry 与操作日志持久性说明见 [docs/guides/observability.md](docs/guides/observability.md)。

## 隐私与第三方请求

- API 默认不向任何第三方发送数据；登录地点查询（`IP_GEO_API_URL`）默认关闭。
- 错误聚合（`SENTRY_DSN`）默认关闭；仅在 `NODE_ENV=production` 且显式配置 DSN 时，5xx/未捕获异常会以脱敏摘要与 requestId 发送到该 DSN 对应的 Sentry/自托管 GlitchTip。不会发送请求头、Cookie、查询串或请求体；配置前请确认接收方与合规要求。
- 一旦配置 `IP_GEO_API_URL`，每次公网登录都会把客户端 IP 发送给该服务以查询归属地。启用前请确认接收方、用途与跨境传输要求，并在自己的隐私政策中向用户披露。
- 更推荐自建或本地 GeoIP 库/服务，把 `IP_GEO_API_URL` 指向自己可控的地址；保留地址、内网与非法 IP 不会外发。

## 文档索引

- **贡献与安全**：[CONTRIBUTING.md](CONTRIBUTING.md)（开发流程、提交规范与测试要求）、[SECURITY.md](SECURITY.md)（安全策略与漏洞报告）
- **开发者指南**：[限流口径与每用户预算](docs/guides/rate-limiting.md)、[运行时功能开关](docs/guides/feature-flags.md)、[监控、可观测性与日志持久性](docs/guides/observability.md)、[已知限制](docs/guides/known-limitations.md)
- **数据库与运维**：[数据库迁移 Runbook](docs/database/migration-runbook.md)、[运维 Runbook](docs/database/operations-runbook.md)、[发布与回滚 Runbook](docs/database/release-runbook.md)、[Staging Runbook](docs/database/staging-runbook.md)、[packages/database/README.md](packages/database/README.md)
- **测试**：[E2E](tests/e2e/README.md)、[性能测试](tests/performance/README.md)、[Web Vitals](tests/performance/WEB_VITALS.md)、[变异测试](tests/mutation/README.md)、[视觉回归](tests/visual/README.md)
- **部署与监控**：[监控接入](docker/monitoring/README.md)、[集中日志](docker/logging/README.md)、[可信代理](docker/trusted-proxies/README.md)、[数据库备份](docker/backup/README.md)、[前端包体积预算](apps/admin-web/BUNDLE_BUDGET.md)

`pnpm check:docs` 会校验上述文档之间的相对链接、锚点与反引号中的 `.md` 路径，断链在 CI 中直接失败。

## 已知限制

- 视觉回归依赖本地 Docker 与已启动的 PostgreSQL / Redis 测试服务，基线只能在固定容器中更新，流程见 [tests/visual/README.md](tests/visual/README.md)。
- 前端覆盖率仍在逐步提高，门禁阈值见 `scripts/check-coverage.mjs`。
- 默认管理员密码只用于本地开发，生产必须显式设置强密码。
- 跨标签页刷新锁降级、创建类接口幂等降级等细节与边界见 [docs/guides/known-limitations.md](docs/guides/known-limitations.md)。

## 贡献与许可

欢迎 issue 与 PR，流程见 [CONTRIBUTING.md](CONTRIBUTING.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

本项目基于 [MIT License](LICENSE) 开源。

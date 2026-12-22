# Uniplate Admin

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

基于 NestJS + React 的后台管理系统模板：RBAC、数据权限、审计日志、软删除与可测试的工程结构，开箱即可二次开发。

## 界面预览

| 登录 | 工作台 |
| --- | --- |
| ![登录页](assets/login.png) | ![工作台](assets/dashboard.png) |

## 特性

- **RBAC 权限模型**：菜单 / 按钮级权限标识，角色可分配菜单与数据权限，接口按权限码鉴权。
- **数据权限（Data Scope）**：全部 / 自定义部门 / 本部门 / 本部门及以下 / 仅本人，5 级过滤自动注入查询。
- **双令牌认证**：15 分钟 access token + 7 天 refresh token（httpOnly Cookie）；单会话策略；refresh 走 CSRF double-submit。
- **审计与日志**：操作日志、登录日志，按天归档，在线表与归档表保留期均可配置。
- **软删除与审计字段**：Prisma 扩展自动填充 `deletedAt`、`creatorId` 等字段。
- **菜单树 / 部门树完整性**：数据库自指 CHECK、环检测、advisory lock 事务内写入。
- **缓存**：Redis + `CacheHelper`（分布式锁，Redis 故障自动降级数据库）。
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
  system-core/      # 业务层：Auth/RBAC + user/role/menu/dept/log 域
tests/
  e2e/              # 全栈 Playwright E2E
  security/         # 安全测试
  performance/      # 性能基准
  accessibility/    # 可访问性测试
  visual/           # 视觉回归（固定容器基线）
```

集成测试位于 `apps/admin-api/test/integration/`。

### 工作区包：源码级 exports（刻意选择）

`@uniplate/contracts`、`@uniplate/server-core`、`@uniplate/system-core` 是内部私有包，刻意采用源码级工作区：根入口（`main` / `types` / `exports["."]`）均指向 `./src/index.ts`，`scripts.build` 保持 `echo no-build`，不产出包级 `dist`。`pnpm build` 只构建 `admin-api`（esbuild 单文件包）与 `admin-web`（Vite 静态资源）。

这是 #156 评估后的结论，不是遗漏：

- **开发体验与 watch**：`pnpm dev:api`（Node `--watch` + `ts-node`）、前端 Vite、Vitest 与类型检查都直接消费源码，改包内代码无需先构建再重启/刷新；改用 `dist` exports 需要为三个包增加独立构建与 watch 编排，并处理测试、类型检查、ts-node 与 Vite 的解析差异。
- **构建与发布**：这些包不发布 npm，制品只由两个 app 的 bundler 产出；`admin-api` 生产镜像运行 esbuild 单文件包，不加载工作区包。改为 `dist` 只增加构建步骤以及 `dist` 过期、切换分支残留的风险，不带来运行时隔离收益。
- **多端消费**：`@uniplate/contracts` 同时被后端 Node、Vite 前端与数据库脚本消费，`server-core` / `system-core` 依赖 Nest 装饰器元数据与 CommonJS；改为制品 exports 需要维护 ESM/CJS 双构建、声明文件、sourcemap 与 package exports 条件矩阵，成本明显高于当前收益。
- **边界保障**：跨包只走包根、禁止深路径导入与反向依赖由 `pnpm check:structure` 持续约束；其中 `check-workspace-exports` 会断言三个包的入口字段、导出子路径与 `build` 脚本，阻止部分字段无意间切到 `dist`。唯一例外是 `@uniplate/contracts` 固定额外暴露源码级 `./client` 与 `./server` 子路径，用于隔离 server-only 契约；两者仍指向 `src`，其他包或任意额外子路径一律拒绝。

未来若这些包需要独立发布或被非 bundler 消费方直接引用，再重新评估；届时应一次性迁移构建链、开发/测试解析与文档，而不是只改 `exports`。

### TypeScript 配置与 project references（刻意取舍）

所有工作区 `tsconfig`（两个 app、四个 package 与根 `tests`）都直接或通过本地配置继承根 `tsconfig.base.json`；根配置只保留公共严格选项，`module` / `moduleResolution` / `jsx` 等运行环境差异留在各自配置中。路径别名只在对应 app 的 `tsconfig.json` 定义：`admin-web` 为 `@/*` 与 `@test/*`，`admin-api` 为 `@/*`；Vite 与 Vitest 配置统一调用 `scripts/lib/tsconfig-aliases.mjs` 从 `tsconfig` 的 `paths` 派生别名映射，不再手写第二份别名表，保证构建、测试与类型检查解析一致。

当前不启用 `composite` 与 project references（#303 评估结论）。工作区内部包按 [源码级 exports](#工作区包源码级-exports刻意选择) 被直接消费，不生成包级 `dist` 或声明文件；`composite` 会强制每个包产出声明与 `.tsbuildinfo`，project references 还需要维护逐包构建顺序，并让消费方在源码与声明产物之间切换，等于在现有单源码管道旁再维护一套构建图。目前用各包 `typecheck`（含测试的 `.typecheck.json`）与两个 app 的构建即可覆盖；其中 `admin-api` 的 `tsconfig.typecheck.json` 使用 `rootDir: "../.."` 把被引用的源码一并检查，避免内部包错误漏检。若未来内部包开始发布 npm、改为 `dist` exports 或包数量/类型检查耗时明显增长，再重新评估 project references，并同步迁移构建、开发、测试与文档。

**依赖工具链的 TypeScript peer 限制（#309）**：`openapi-typescript@7.13.0` 的 peer 范围只声明 `typescript: ^5.x`，而本仓库通过 catalog 使用 TypeScript 6（当前 6.0.3）。`pnpm check:api-types` 在当前组合下可通过对已提交 schema 的无差异校验，但这属于上游未声明的组合；升级 TypeScript 前先确认 `openapi-typescript` 已声明支持，在支持前不要升级到 TypeScript 7。版本以 `pnpm-workspace.yaml` 与 `apps/admin-web/package.json` 为准。

### 前端构建期环境变量与 Turbo 缓存

Vite 会在构建期把 `VITE_*`（如 `VITE_API_BASE_URL`）内联进前端制品，所以 `turbo.json` 的 `build.env` 显式声明了 `VITE_*`，让所有当前与未来新增的 `VITE_*` 变量自动进入 Turborepo 缓存哈希，避免不同 API 地址复用同一份缓存产物。新增非 `VITE_` 前缀的构建期环境变量时，也要同步加入 `tasks.build.env` 或 `globalEnv`。

`VITE_API_BASE_URL` 只在构建期生效：由 Vite 内联进前端产物，容器启动后再改环境变量无效，必须重新构建。留空时使用默认值 `/api`（同源反向代理）。本地开发可在 `apps/admin-web` 下复制 `.env.example` 为 `.env.local` 后修改（变量说明见该文件）；Docker 构建用 `--build-arg VITE_API_BASE_URL=https://api.example.com` 传入，生产 compose 从 `.env.prod` 读取同名变量并作为 build arg 传入，修改后需 `--build` 重建 web 镜像。

## 快速开始

环境要求：Node.js >= 26 < 27（见 `.nvmrc`）、pnpm 11、Docker。

```bash
pnpm install
pnpm setup   # 补齐 env、启动 PostgreSQL/Redis、执行迁移、非生产环境 seed
pnpm dev     # 一个终端同时起 API（:8080）与 Web（:8081）
```

打开 http://localhost:8081 登录。`pnpm setup` 是幂等的：已存在的 env 文件不会被覆盖（只补齐 pgAdmin 的空值，供可选的 `pgadmin` profile 使用），重复执行也安全。只想启动数据库时用 `pnpm db:up`。

默认管理员：`admin` / `admin123`（仅供本地开发，首次登录后请立即修改；生产环境必须通过 `SEED_ADMIN_PASSWORD` 设置强密码）。

### 手动步骤（附录）

需要逐步控制或排错时，`pnpm setup` 等价于：

```bash
# 三个 env 文件均不入库，复制示例后按需修改
# install -m 600 直接以仅属主可读写创建，避免先 cp 再 chmod 之间的可读窗口
install -m 600 apps/admin-api/.env.example apps/admin-api/.env
install -m 600 packages/database/.env.example packages/database/.env
# 根目录 .env 供开发 compose 插值（端口 / 项目名等）
install -m 600 .env.example .env
# 已存在的 .env 也请收紧权限
chmod 600 .env apps/admin-api/.env packages/database/.env
# 需要 pgAdmin 时再设置 PGADMIN_DEFAULT_EMAIL 与 PGADMIN_DEFAULT_PASSWORD
# （口令可用 openssl rand -hex 24 生成；pnpm setup 也会自动补齐空值）
# 并用 --profile pgadmin 启动

docker compose up -d
pnpm -F @uniplate/database migrate
NODE_ENV=development SEED_ALLOW_DESTRUCTIVE=true pnpm -F @uniplate/database seed

pnpm dev:api   # 仅 API：http://localhost:8080 ，Swagger：http://localhost:8080/swagger
pnpm dev:web   # 仅 Web：http://localhost:8081
```

开发环境默认依赖：

| 服务 | 地址 | 默认凭据 |
| --- | --- | --- |
| PostgreSQL 16 | `localhost:5432` | `user` / `password`，库 `uniplate` |
| Redis 7 | `localhost:6379` | 无认证（生产强制密码 + 应用 ACL 用户，见运维 Runbook） |
| pgAdmin 4（可选 profile） | `localhost:5050` | 根目录 `.env` 的 `PGADMIN_DEFAULT_EMAIL` / `PGADMIN_DEFAULT_PASSWORD`（无默认口令，启用 profile 时未设置会启动失败） |

三个服务都只监听 `127.0.0.1`，宿主机端口可用 `POSTGRES_PORT` / `REDIS_PORT` / `PGADMIN_PORT` 覆盖。pgAdmin 4 位于 `pgadmin` profile，默认不启动；需要时先在根目录 `.env` 设置 `PGADMIN_DEFAULT_EMAIL` 与 `PGADMIN_DEFAULT_PASSWORD`（口令可用 `openssl rand -hex 24` 生成），再执行 `docker compose --profile pgadmin up -d`。它不再内置默认口令，启用 profile 时未设置或为空，pgAdmin 容器会报错退出。

从写死 `container_name` 的旧版本升级时，先执行 `docker compose down`（不要加 `-v`，数据卷会保留）再 `docker compose up -d`，否则旧容器仍会占用默认端口。

### 多个 worktree 并行开发

Compose 没有写死容器名：容器、网络与命名数据卷都以 Compose 项目名隔离，默认项目名是工作目录名，因此各 worktree 天然属于不同项目；也可以在每个 worktree 的根目录 `.env` 显式设置 `COMPOSE_PROJECT_NAME`。宿主机端口是唯一共享资源，必须错开：

```bash
# worktree B 的根目录 .env
COMPOSE_PROJECT_NAME=uniplate-wt-b
POSTGRES_PORT=5433
REDIS_PORT=6380
PGADMIN_PORT=5051
```

`.env`、`apps/admin-api/.env`、`packages/database/.env` 都是被 gitignore 的本地产物，不会随 worktree 复制，需按上面的初始化步骤分别创建；后两个文件里的 `DATABASE_URL` / `REDIS_URL` 要指向该 worktree 的端口（如 `postgresql://user:password@localhost:5433/uniplate`、`redis://localhost:6380`）。E2E 同理，用 `E2E_DATABASE_URL` / `E2E_REDIS_URL` 指向同一组端口，否则两个 worktree 会连到同一个库并互相重置数据。在哪个 worktree 执行 `docker compose down`，只影响该 worktree 自己的项目。

## 测试与质量门禁

| 目的 | 命令 |
| --- | --- |
| 平台层 / 业务层单测 | `pnpm -F @uniplate/server-core test` / `pnpm -F @uniplate/system-core test` |
| 数据库 seed 单测 | `pnpm -F @uniplate/database test` |
| API 单测（含 controller 契约测试） | `pnpm -F admin-api test` |
| API 集成（Testcontainers，需 Docker） | `pnpm -F admin-api test:integration` |
| 前端测试 | `pnpm -F admin-web test` |
| 全栈 E2E / 冒烟 / 关键路径 | `pnpm test:e2e` / `pnpm test:e2e:smoke` / `pnpm test:e2e:critical` |
| E2E flaky 摘要 | `pnpm test:e2e:flaky`（在 `pnpm test:e2e` 后运行） |
| 包边界 / 测试类型 / 迁移门禁 | `pnpm check:structure` / `pnpm check:test-types` / `pnpm check:migrations` |
| 安全 / 性能 / 可访问性 / 视觉 | `pnpm test:security` / `pnpm test:performance` / `pnpm test:accessibility` / `pnpm test:visual` |
| 关键页面 Web Vitals 预算（生产构建） | `pnpm test:web-vitals`（口径与基线见 [tests/performance/WEB_VITALS.md](tests/performance/WEB_VITALS.md)） |
| k6 负载基线（独立 perf 库） | `pnpm test:perf:smoke` / `pnpm test:perf:load` / `pnpm test:perf:stress` / `pnpm test:perf:soak` / `pnpm test:perf:spike` |
| 覆盖率门禁 | `pnpm test:api:cov && pnpm -F admin-api test:integration && pnpm test:web:cov && pnpm merge:coverage && pnpm check:coverage` |
| 变异测试（试点，仅报告） | `pnpm test:mutation`（或 `pnpm test:mutation:server-core` / `:system-core` / `:admin-web`） |

E2E 首次运行前需 `pnpm test:e2e:setup` 创建独立测试库；之后每次运行会自动重置 / seed 测试库（不影响开发库）。更多细节见 [CONTRIBUTING.md](CONTRIBUTING.md)。

变异测试使用 StrykerJS 对 4 个关键试点文件验证断言有效性，报告写入 `reports/mutation/<包>/index.html`。试点阶段阈值设为高 80 / 低 70、`break: null`，只报告不阻断；夜间工作流 `.github/workflows/mutation.yml` 每天定时运行并上传报告，不占用 PR 必需的 `unit` 作业。试点范围、报告查看方式与等价存活变异说明见 [tests/mutation/README.md](tests/mutation/README.md)。

API 覆盖率会合并单测与集成测试结果：`pnpm test:api:cov` 产出各包单测覆盖率，`pnpm -F admin-api test:integration` 产出 `apps/admin-api/coverage-integration/`，`pnpm merge:coverage` 将其合并到 `coverage/merged/<包>/` 供 `pnpm check:coverage` 校验；`admin-web` 仍使用单测覆盖率。CI 中 `unit` 与 `integration` 并行产出原始覆盖率，独立的 `coverage` 作业下载两边产物后执行合并与门禁（#387）。集成覆盖率排除项（入口、公共出口、测试文件与纯 DTO）在 `apps/admin-api/vitest.integration.config.ts` 中显式列出。

CI 的 `e2e` 作业会依次执行冒烟与关键路径（`pnpm test:e2e:smoke` / `pnpm test:e2e:critical`）以及关键页面 Web Vitals 性能预算（`pnpm test:web-vitals`，超限即失败），并始终把 flaky 摘要写入 Job Summary、上传 `e2e-playwright-reports` artifact（含 `test-results/web-vitals/report.json`）。关键路径清单、flaky 指标口径与阈值见 [tests/e2e/README.md](tests/e2e/README.md)；Web Vitals 口径与基线见 [tests/performance/WEB_VITALS.md](tests/performance/WEB_VITALS.md)。

视觉回归 `pnpm test:visual` 在固定 Playwright 容器（`docker/Dockerfile.visual`，Playwright 官方镜像与运行时版本均固定）中执行，需要本机有可用的 Docker 与 PostgreSQL / Redis 测试服务；CI 的 `visual` 作业运行同一命令。截图基线只在容器内生成和校验，更新流程及审查要求见 [tests/visual/README.md](tests/visual/README.md)。

`.github/workflows/ci.yml` 在 push 到 `main` 与 PR 时运行 `pr-metadata`、`unit`、`integration`、`coverage`、`e2e`、`perf`、`visual`、`docker` 八个作业；其中 `pr-metadata`、`unit`、`integration`、`coverage`、`e2e`、`visual`、`docker` 七项是 `main` 分支保护的必需检查（strict），`perf` 只跑 30s k6 冒烟、失败不阻塞合并。`unit` 与 `integration` 并行启动，`coverage` 在两者完成后合并覆盖率并执行门禁（#387）。详见 [CONTRIBUTING.md](CONTRIBUTING.md#ci-作业与分支保护)。

k6 负载基线需要先准备独立 perf 库与大数据集（`pnpm perf:seed`），SLO、场景权重、首版基线数字与环境变量见 [tests/performance/README.md](tests/performance/README.md)。

若提示 Playwright 浏览器缺失（本机缓存里只有其他项目的浏览器版本，或默认缓存目录不可写），先执行 `pnpm test:e2e:install`：它会把当前 Playwright 版本所需的 Chromium 安装到项目内 `playwright/.cache/ms-playwright`（已被 `.gitignore` 忽略），之后的 `test:e2e*` / `test:security` 等脚本会自动使用该缓存；未安装时仍回退 Playwright 默认的全局缓存。

## 部署

完整的发布前检查、发布步骤、发布后验证、回滚决策树与镜像保留约定见 [docs/database/release-runbook.md](docs/database/release-runbook.md)。

```bash
install -m 600 .env.prod.example .env.prod   # 修改数据库密码与 JWT_SECRET
docker compose -f docker-compose.prod.yml --env-file .env.prod up -d --build

# 首次初始化时手动执行 seed（seed 服务属于 seed profile，不随 up 启动）
docker compose -f docker-compose.prod.yml --env-file .env.prod run --rm seed
```

- 正式发布使用显式 `IMAGE_TAG`（推荐干净提交的短 SHA）：在 `.env.prod` 设置 `IMAGE_TAG=<tag>` 后执行 `docker compose -f docker-compose.prod.yml --env-file .env.prod --profile seed build`（seed 属于 seed profile，构建时显式带上）。首次部署或需要同时重建 Web 时 `up -d --no-build`；**API 常规发布/回滚用下面的 `scripts/rolling-deploy.sh` 逐个槽位切换（零停机）**。`api` / `web` / `migrate` / `seed` 四个本地镜像共用该 tag，未设置时回退 `latest`。
- 旧发布 tag 用 `pnpm docker:prune` 清理（默认每个仓库保留最近 3 个发布 tag，先 dry-run；`-- --apply` 才删除，`latest`/临时 tag/在用容器镜像不清理）。
- `SEED_ADMIN_PASSWORD` 在生产环境必填；`SEED_ALLOW_DESTRUCTIVE` 默认 `false`，确认要初始化生产数据时才显式设为 `true`。
- API 容器启动前由 `migrate` 服务执行 `packages/database/scripts/migrate.mjs`：先对未应用迁移中的大表索引做事务外 `CREATE INDEX CONCURRENTLY`，再执行 `prisma migrate deploy`。直接调用 Prisma CLI 会绕过该步骤，在大表上阻塞写入。
- **滚动发布（#358）**：API 以 `api-blue` / `api-green` 双实例常驻运行（`docker-compose.prod.yml` 的 `x-api-common` 锚点共享配置），每个槽位挂独立操作日志 spool 卷（`operation_log_spool_blue` / `operation_log_spool_green`，禁止跨实例共享）。日常发布先按上一条用显式 `IMAGE_TAG` 构建镜像，再执行 `IMAGE_TAG=<tag> bash scripts/rolling-deploy.sh --env-file .env.prod --no-build`（脚本也支持不带 `--no-build` 自行构建，或 `pnpm deploy:rolling`）：先确保 postgres/redis 运行并就绪 → `run --rm migrate` → 按 blue、green 顺序 `up -d --no-deps --force-recreate`，每个槽位必须通过 `/health/ready`，并等待 `ROLLOUT_SETTLE_SECONDS`（默认 6 秒，大于 nginx `fail_timeout=5s`）让 nginx 结束该槽位的被动摘除期后再重建下一个槽位（否则两个槽位会短暂同时不可用返回 502）；任一槽位失败时另一槽位继续服务，修复后重跑即可收敛。`--no-build` 跳过构建、`--no-migrate` 跳过迁移、`--env-file` 指定环境文件（默认 `.env.prod`）。回滚时用 `IMAGE_TAG=<旧镜像 tag> bash scripts/rolling-deploy.sh --no-build --no-migrate`。两个槽位通过 `API_BLUE_PORT`（默认 8080）/ `API_GREEN_PORT`（默认 8081）仅绑定宿主机回环供探活与排障，外部流量统一经 nginx；两个槽位共享镜像 `uniplate-admin-api:${IMAGE_TAG:-latest}`（与发布 runbook 的 `IMAGE_TAG` 约定一致；`IMAGE_TAG` 未设置时回退 `latest`）。
- **滚动重启零 5xx 验证**：`bash scripts/rolling-restart-check.sh`（或 `pnpm check:rolling`）在本地 Docker 中启动 PostgreSQL、Redis、双 API 槽位与 nginx，持续请求 `http://127.0.0.1:18092/api/health/live`，期间依次 `docker stop -t 65` + `docker start` 两个槽位，每个槽位等待 `/health/ready` 并等待 `ROLLOUT_SETTLE_SECONDS`（默认 6 秒）后进入下一个，最后断言 5xx 与连接错误均为 0（429 限流单独计数）。首次会构建镜像；先跑过 `bash scripts/docker-smoke.sh` 后加 `--no-build` 复用镜像。
- Web 容器用 Nginx 托管静态文件并把 `/api/` 反向代理到 `api-blue` / `api-green` 两个 API 槽位（upstream 轮询 + 被动健康检查：一次连接失败即摘除 5 秒并重试另一健康实例；`proxy_next_upstream` 只对未发出或幂等请求重试，避免非幂等请求重复写入），仅暴露 80 端口；前置网关必须终结 TLS 并传递 `X-Forwarded-Proto: https`。
- 前端 API 基础地址 `VITE_API_BASE_URL` 是**构建期**变量（Vite 内联进产物，运行时容器环境变量不生效）：默认留空时同源走 `/api` 反向代理；直连独立 API 域名时在 `.env.prod` 设置完整 URL，再用 `--build` 重建 web 镜像。直接用 Docker 构建时对应 `--build-arg VITE_API_BASE_URL=...`。
- `NODE_ENV` 无默认值，独立部署（docker run / k8s / pm2 / systemd）必须显式设置。
- `TRUST_PROXY` 生产环境不能设为 `true`：单层 Nginx 用 `1`，或填写受信网关的 IP/CIDR。
- 前置网关不在 `127.0.0.1` 时，在 `docker/trusted-proxies/` 下按网关写 `*.conf`（每条 `set_real_ip_from <IP/CIDR>;`）。compose 已默认挂载该目录；不声明时 nginx 会忽略 `X-Forwarded-For`，客户端 IP 全部变成 nginx 自身地址。详见 [docker/trusted-proxies/README.md](docker/trusted-proxies/README.md)。
- API 的优雅关闭窗口默认 60s（`API_STOP_GRACE_PERIOD`）：收到 SIGTERM/SIGINT 后先停止接收新请求并等待在途请求（上限由 `REQUEST_TIMEOUT_MS` 控制，默认 30s），再并发 drain 操作日志与登录日志（上限 20s）以及日志保留任务（停止调度并等待当前归档批次，上限 10s），最后释放 Prisma/Redis。调大 `REQUEST_TIMEOUT_MS` 时须按「请求超时秒数 + 20s」同步调大该窗口并保留余量，否则仍可能在审计日志落库前被 SIGKILL。
- 健康检查：`GET /health/live` 只反映进程存活，恒返回 200 且不访问 DB/Redis，镜像 `HEALTHCHECK`（以及 k8s `livenessProbe`）应使用它，依赖抖动不会触发容器重启风暴；`GET /health/ready`（`GET /health` 为兼容别名）并行探测 PostgreSQL 与 Redis，每个依赖独立 1.5s 超时，成功结果缓存 1s、失败结果短缓存 5s，任一依赖不可用或实例进入优雅关闭后立即返回 503，应作为 k8s `readinessProbe` / 负载均衡健康检查。
- postgres 默认开启 WAL 归档（`archive_mode=on`、`wal_level=replica`、`archive_timeout=60`），归档目录由 `POSTGRES_WAL_ARCHIVE_DIR` 指定（默认 `./backups/wal-archive`，内容等同数据库本身，权限 700）。这是时间点恢复（PITR）的前提；目录需要定期同步到异地存储。验证：`docker compose -f docker-compose.prod.yml exec postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -c "SHOW archive_mode;" -c "SELECT * FROM pg_stat_archiver;"'`。
- PITR 工具：`pnpm db:basebackup` 生成基线备份（保留 14 天），`DRY_RUN=1 pnpm db:wal:prune` 预览旧 WAL 清理（确认已异地保存后加 `CONFIRM_WAL_PRUNE=yes`），`pnpm db:pitr:restore -- --time '2026-12-18 20:30:00+08'` 在临时实例里恢复到指定时间点供核对（不触碰生产数据卷）。逻辑备份/恢复仍是 `pnpm db:backup` / `pnpm db:restore`。
- 操作日志投递前会先原子落盘到本地 spool（`OPERATION_LOG_SPOOL_DIR`，默认 `<cwd>/data/operation-log-spool`）。`docker-compose.prod.yml` 为两个 API 槽位分别挂载独立的持久命名卷 `operation_log_spool_blue` / `operation_log_spool_green`（挂载于 `/var/lib/uniplate/operation-log-spool`，由镜像内预创建并归属 `app` 用户）；直接部署到 k8s / systemd / docker run 时必须把该目录挂到可写持久卷，且每个实例使用各自独立的卷，不要放 `tmpfs` 或跨实例共享 NFS。

### 限流口径与每用户预算（#413）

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
- **压测**：k6 的 `http_rate_limited` 速率单独设阈值（`rate<0.001`，stress/spike 为 `<0.05`），延迟阈值只统计 `expected_response:true` 的响应，429 不会被当成快速响应稀释 p95/p99；压测环境用 `THROTTLE_ENABLED=false` 时该指标应为 0，详见 [tests/performance/README.md](tests/performance/README.md)。

### 运行时功能开关（Feature Flag）

不接入外部 SaaS 的轻量 feature flag（#358）：默认关闭，支持用户/角色白名单与按百分比灰度，配置持久化在 `sys_feature_flag`，写入后立即失效 Redis 缓存（`cache:feature-flags`，5 分钟 TTL；版本号 `cache:feature-flags:ver`；Redis 故障时降级为直接查库）。

- **评估规则**（`SysFeatureFlagService.isEnabled(flagKey, currentUser)` / `GET /sys-feature-flags/evaluate`）：未配置或总开关 `enabled=false` → `false`（所有调用方走旧路径）；`enabled=true` 时用户白名单或任一角色白名单命中 → `true`；否则对已登录用户按 `FNV-1a("flagKey:userId") % 100 < rolloutPercent` 稳定分桶（同一用户对同一开关始终得到同一结果），匿名用户不参与百分比灰度。
- **管理端**：系统管理 → 功能开关（`/system/feature-flags`；列表/创建/更新/删除权限分别为 `system:flag:list` / `system:flag:add` / `system:flag:edit` / `system:flag:remove`）。接口：`GET /sys-feature-flags`（分页 + `flagKey` 模糊搜索）、`POST /sys-feature-flags`、`PATCH /sys-feature-flags/:id`（`flagKey` 创建后不可修改）、`DELETE /sys-feature-flags/:id`；评估接口 `GET /sys-feature-flags/evaluate` 仅需登录，返回 `{ [flagKey]: boolean }`（未配置的 key 不在结果中，按 `false` 处理）。
- **后端使用**：注入 `SysFeatureFlagService`，调用 `await this.featureFlags.isEnabled("new-dashboard", currentUser)`；未配置或总开关关闭时返回 `false`，调用方继续走旧路径。
- **授权与默认**：seed 创建「功能开关」菜单与 3 个按钮权限并授予超级管理员角色（`roleId=1`）；其他角色由管理员在「角色管理 → 分配菜单」中授权。新建开关默认 `enabled=false, rolloutPercent=0`，不配置任何开关时所有 `isEnabled` 都返回 `false`。

### Staging 环境

**staging = `NODE_ENV=production` + `SWAGGER_ENABLED=true`**。不新增 `NODE_ENV=staging` 枚举（API 会拒绝该值），直接复用 `docker-compose.prod.yml` 与全部生产校验/安全保护，仅在 staging 显式开启 `/swagger`；`/swagger` 无认证，必须由入口网关或内网访问控制保护。staging 的数据库、Redis、卷、密钥与访问域名必须与生产隔离。

```bash
install -m 600 .env.staging.example .env.staging   # 修改口令、JWT_SECRET、CORS_ORIGIN 与数据库连接串
docker compose -f docker-compose.prod.yml --env-file .env.staging up -d --build

# 首次初始化时手动执行 seed（seed 服务属于 seed profile，不随 up 启动）
docker compose -f docker-compose.prod.yml --env-file .env.staging run --rm seed
```

完整步骤（含数据库角色准备、seed 强密码要求与验收命令）见 [docs/database/staging-runbook.md](docs/database/staging-runbook.md)。

### 监控与告警

完整的 Prometheus 抓取、黑盒健康探测、Alertmanager 规则与 Grafana 面板接入步骤见 [docker/monitoring/README.md](docker/monitoring/README.md)。所有阈值均为起始值，需按实际流量与 SLO 调整：

- [Prometheus 抓取示例](docker/monitoring/prometheus/prometheus.yml) 与 [blackbox 健康探测配置](docker/monitoring/prometheus/blackbox.yml)
- 告警规则：[API / 健康检查 / 操作日志 / Cron](docker/monitoring/prometheus/api-alerts.yml)、[Redis](docker/monitoring/prometheus/redis-alerts.yml)、[数据库备份 Cron](docker/monitoring/prometheus/backup-alerts.yml)
- Grafana 面板：[Uniplate API 概览](docker/monitoring/grafana/uniplate-dashboard.json)、[Uniplate Redis](docker/monitoring/grafana/redis-dashboard.json)
- 集中日志采集（可选）：[Loki + Alloy 与云日志接入说明](docker/logging/README.md)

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

#### 浏览器 Web Vitals

前端生产构建通过 `web-vitals` 采集 LCP / INP / CLS，匿名上报到
`POST /api/metrics/web-vitals`；后端校验指标名与路由白名单后导出
`web_vitals_lcp_seconds{route}`、`web_vitals_inp_seconds{route}` 与
`web_vitals_cls{route}` 三个 Prometheus 直方图，主面板提供按路由的 P75 面板。
需开启 `METRICS_ENABLED=true` 并配置 `METRICS_TOKEN` 才有数据。采集口径、CI
预算与基线见 [tests/performance/WEB_VITALS.md](tests/performance/WEB_VITALS.md)。

#### 数据库可观测性

- **连接池指标**（`/metrics`）：`db_pool_connections_used`（使用中）、`db_pool_connections_available`（空闲可用）、`db_pool_connections_waiting`（等待获取连接的查询数）。`waiting` 持续大于 0 说明连接池已打满，应结合 `DB_CONNECTION_LIMIT` 与实例数排查。数据来自 Prisma `$metrics`，每次抓取时刷新；读取失败保留上一次采样。
- **慢查询日志**：应用侧由 `DB_SLOW_QUERY_MS`（默认 200ms，`0` 关闭）控制，pino 输出结构化记录（`msg="慢查询"`、`requestId`、`durationMs`、`thresholdMs`、`target`、`query`），只记录带 `$1` 占位符的 SQL 模板，不记录参数值。`requestId` 与响应头 `X-Request-Id` 一致，可直接在日志平台按请求串联。PostgreSQL 侧由 compose 的 `log_min_duration_statement`（`POSTGRES_LOG_MIN_DURATION_MS`，默认 200ms）写入容器日志，并用 `log_parameter_max_length=0` 禁止参数值落盘。
- **外部依赖指标与熔断**：Geo 归属地查询（`IP_GEO_API_URL`）导出 `external_dependency_requests_total{dependency="ip_geo",outcome}`、`external_dependency_duration_seconds{dependency="ip_geo",outcome}` 与 `external_dependency_circuit_open{dependency="ip_geo"}`。连续失败达到 `IP_GEO_CIRCUIT_FAILURES`（默认 5）后熔断，`IP_GEO_CIRCUIT_COOLDOWN_MS`（默认 30000）内不再请求，冷却后只放行一个探测；失败不影响登录流程。
- **pg_stat_statements**：compose 的 postgres 已配置 `shared_preload_libraries`，执行迁移后可 `SELECT * FROM pg_stat_statements LIMIT 1;` 查询语句级统计；`pnpm audit:indexes` 也会使用它。迁移账号不是超级用户时（生产常见），需由 DBA 手动执行 `CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`。

#### 链路追踪（OpenTelemetry）

默认关闭，不产生任何额外导出或日志字段。在 `.env.prod` / `.env.staging` 配置 `OTEL_EXPORTER_OTLP_ENDPOINT`（如 `http://otel-collector:4318`，SDK 自动追加 `/v1/traces`）后启用，OTLP/HTTP（protobuf）可对接 OpenTelemetry Collector 或 Jaeger all-in-one；`OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` 可指定完整 traces 端点（优先于基础端点），`OTEL_SERVICE_NAME` 默认 `admin-api`，`OTEL_SDK_DISABLED=true` 可强制关闭。

- 自动插桩 HTTP、Express、Prisma、ioredis 与 Node `fetch`（undici），W3C `traceparent` 默认透传；`/health*` 与 `/metrics` 不采样。
- 每个 HTTP server span 写入 `http.request_id` 属性（即 `X-Request-Id`）；pino 每条日志在启用时自动附带 `trace_id` / `span_id`，后台任务额外附带 `job_run_id`。
- 定时任务与后台作业（日志归档/保留清理、日志批量清理、RBAC 缓存版本补递增重试）各自包裹一个 `job.*` span，并写入 `job.name`、`job.run_id`、`job.type` 属性；可用 `OTEL_TRACES_SAMPLER` / `OTEL_TRACES_SAMPLER_ARG` 控制采样。
- 关闭（未配置端点）时 `@opentelemetry/api` 走 no-op，日志格式与原行为保持一致；应用关闭时通过 Nest 生命周期 flush 尚未导出的 span。

#### 操作日志持久性与丢失判定标准

操作日志的投递语义是 **at-least-once（至少一次）**，不是 exactly-once，也不是绝对零丢失。具体判定标准如下：

- **已确认不丢**：已成功落盘到 spool 的记录，即使在线表写入失败、死信表也写入失败或进程被 SIGKILL / 崩溃，记录仍保留在磁盘，下次启动按文件顺序重放。写库或死信成功但尚未删除 spool 文件时崩溃，重启后会再次投递，在线表或死信表可能各出现一条重复记录；这是 at-least-once 的正常代价，人工补录 / 统计时可按 `operationTime` 与业务字段去重。清理 spool 文件失败不会记入 `lost`，只计入 `spool_failure_total` 并在下次启动时重放。
- **可能丢失（第 1、2 种计入 `operation_log_lost_total`）**：
  1. 未启用 spool，或 spool 落盘失败已降级为内存投递后，进程内队列达到上限（默认 10,000）被丢弃；
  2. 落盘失败降级为内存后，重试耗尽且死信也写入失败；
  3. spool 读取失败或文件损坏（损坏文件被隔离为 `.corrupt`）、所在磁盘 / 持久卷损坏或丢失。读取失败和文件损坏本身不计入 `lost`，只计入 `operation_log_spool_failure_total` 并保留文件；若磁盘随后损坏导致无法恢复则实际丢失。
- **不在投递语义覆盖范围（不产生日志）**：未认证的 `@Public` 请求、未标注 `@BizLog` 的接口、响应拦截回调执行前进程已崩溃、日志 payload 在内存中构建阶段崩溃，以及本地磁盘 / 持久卷本身损坏、丢失。spool 无法防止磁盘写满：落盘失败会计入 `operation_log_spool_failure_total`，随后降级为内存投递并可能最终计入 `lost`，因此仍需监控 spool 目录所在磁盘容量和 `operation_log_spool_pending`。
- **配置**：`OPERATION_LOG_SPOOL_DIR` 指定 spool 目录，未配置时默认 `<cwd>/data/operation-log-spool`，`NODE_ENV=test` 未显式配置时关闭；显式设为 `off` / `false` / `disabled` 可关闭（仅建议本地调试，关闭后退化为纯内存队列）。每个实例必须使用独立的本地持久目录，不要跨实例共享同一目录，否则同一记录会被多个实例重复重放。单个 spool 文件采用临时文件写完、`fsync`、原子 `rename` 后才视为落盘；损坏文件会被改名为 `*.corrupt` 保留现场，排查后人工清理。

## 隐私与第三方请求

- API 默认不向任何第三方发送数据；登录地点查询（`IP_GEO_API_URL`）默认关闭。
- 错误聚合（`SENTRY_DSN`）默认关闭；仅在 `NODE_ENV=production` 且显式配置 DSN 时，5xx/未捕获异常会以脱敏摘要与 requestId 发送到该 DSN 对应的 Sentry/自托管 GlitchTip。不会发送请求头、Cookie、查询串或请求体；配置前请确认接收方与合规要求。
- 一旦配置 `IP_GEO_API_URL`，每次公网登录都会把客户端 IP 发送给该服务以查询归属地。启用前请确认接收方、用途与跨境传输要求，并在自己的隐私政策中向用户披露。
- 更推荐自建或本地 GeoIP 库/服务，把 `IP_GEO_API_URL` 指向自己可控的地址；保留地址、内网与非法 IP 不会外发。

## 文档

- [CONTRIBUTING.md](CONTRIBUTING.md)：开发流程、提交规范与测试要求
- [SECURITY.md](SECURITY.md)：安全策略与漏洞报告方式
- [docs/database/migration-runbook.md](docs/database/migration-runbook.md)：迁移编写、上线与回滚
- [docs/database/operations-runbook.md](docs/database/operations-runbook.md)：备份恢复、监控与日志归档等日常运维
- [docs/database/release-runbook.md](docs/database/release-runbook.md)：发布前检查、发布步骤与回滚决策
- [docs/database/staging-runbook.md](docs/database/staging-runbook.md)：预发环境搭建与验收

`pnpm check:docs` 会校验上述文档之间的相对链接、锚点与反引号中的 `.md` 路径，断链在 CI 中直接失败。

## 已知限制

- 视觉回归依赖本地 Docker 与已启动的 PostgreSQL / Redis 测试服务；基线只能在固定容器中更新，流程见 [tests/visual/README.md](tests/visual/README.md)。
- 前端覆盖率仍在逐步提高，门禁阈值见 `scripts/check-coverage.mjs`。
- 默认管理员密码只用于本地开发，生产必须显式设置强密码。
- 跨标签页刷新锁在无 Web Locks 的非安全上下文（如内网 HTTP）降级为 localStorage 租约。租约没有原子 CAS，极端交错下两个标签页可能同时刷新，单会话策略会让其中一方被登出（重新登录又会踢掉另一方）。fence + 随机稳定窗口已把窗口压到毫秒级，影响仅限互踢/重新登录，不会产生脏数据。
- 创建类接口可选支持 `Idempotency-Key`（`POST /sys-users`、`/sys-roles`、`/sys-menus`、`/sys-depts`，仅请求携带 1-128 个可见 ASCII 的键时生效）：Redis 以「用户 + 方法 + 路径 + key」去重并保存首次成功响应 24h，相同 key 与相同请求体重放首次响应且只写库一次；相同 key 不同请求体或等待在途请求超时返回 409。前端创建表单按一次逻辑提交生成 key，失败重试（表单内容不变）与 401 刷新重放时复用同一 key。不带 key 时行为不变；其他 POST（登录、改密、批量操作等）不启用。Redis 不可用时降级为无幂等执行（由数据库唯一约束兜底，同名不同 path 的菜单仍可能重复创建）。

## 贡献与许可

欢迎 issue 与 PR，流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

本项目基于 [MIT License](LICENSE) 开源。

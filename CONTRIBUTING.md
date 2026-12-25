# 贡献指南

感谢参与 Uniplate Admin。本文档说明本地开发、提交规范与合并前检查。

## 环境要求

- Node.js >= 26 < 27（见 `.nvmrc`）
- pnpm 11
- Docker（PostgreSQL / Redis / 集成测试 / E2E）

## 本地开发

1. Fork 并克隆仓库，安装依赖并初始化环境：

   ```bash
   pnpm install   # prepare 会自动启用 .githooks（已有 core.hooksPath 时不覆盖）
   pnpm setup   # 补齐 env、启动 PostgreSQL/Redis、执行迁移、非生产环境 seed
   ```

   `pnpm setup` 幂等，重复执行安全；之后用 `pnpm dev` 在一个终端同时起 API 与 Web（也可分别用 `pnpm dev:api` / `pnpm dev:web`）。

   需要逐步控制或排错时的等价手动命令：

   ```bash
   install -m 600 apps/admin-api/.env.example apps/admin-api/.env
   install -m 600 packages/database/.env.example packages/database/.env
   install -m 600 .env.example .env   # 根目录 .env：compose 插值（端口 / 项目名 / 可选 pgAdmin 凭据）
   chmod 600 .env apps/admin-api/.env packages/database/.env   # 已有的 .env 也收紧权限
   # 需要 pgAdmin 时：设置 PGADMIN_DEFAULT_EMAIL 与 PGADMIN_DEFAULT_PASSWORD（openssl rand -hex 24），
   # 并用 docker compose --profile pgadmin up -d 启动
   docker compose up -d
   pnpm -F @uniplate/database migrate
   NODE_ENV=development SEED_ALLOW_DESTRUCTIVE=true pnpm -F @uniplate/database seed
   ```

   多个 worktree 并行开发时，每个 worktree 需独立创建上述 `.env` 并错开宿主机端口，见 [README 的多 worktree 说明](README.md#多个-worktree-并行开发)。

2. 从 `main` 建分支，前缀与变更类型对应：`feat/`、`fix/`、`chore/`、`docs/`、`test/`。
3. 修改代码并补充测试，跑通下文的检查后再提交 PR。

### GitHub CLI 凭据与 `.envrc`

- 需要操作 issue / PR / Projects 时，用 `gh auth login` 登录并把凭据存入系统钥匙串（keyring）；不要用明文令牌文件替代。
- 禁止把 `GH_TOKEN` / PAT 写进 `.envrc`、脚本或任何仓库文件。direnv 的 `.envrc` 只放非敏感默认值（参考 [`.envrc.example`](.envrc.example) 中的 `GH_REPO`），且必须 `chmod 600 .envrc`；`.envrc` 已被 `.gitignore` 忽略。
- 发现令牌落入本地文件或日志时，先在 GitHub 设置中撤销（或调用 GitHub 的凭据撤销 API），再执行 `gh auth login` 重新登录；只删除本地文件不算完成轮换。

## 工作区包 exports 约定

`@uniplate/contracts`、`@uniplate/server-core`、`@uniplate/system-core` 刻意采用源码级工作区：根入口（`main` / `types` / `exports["."]`）指向 `./src/index.ts`，`scripts.build` 保持 `echo no-build`，不生成包级 `dist`；`pnpm build` 只产出两个 app 与数据库 seed bundle（`packages/database/dist/seed.js`）的制品。`pnpm check:structure` 中的 `check-workspace-exports` 会断言上述约定，默认只允许根入口与 `package.json`。

唯一例外是 `@uniplate/contracts`：为隔离 Redis key 等 server-only 契约，它固定额外暴露源码级 `./client`（`./src/client.ts`）与 `./server`（`./src/server.ts`）子路径；`check-workspace-exports` 要求两者仍指向源码且只有 `types` / `default` 条件，其他包或任意额外子路径一律拒绝。前端只能导入 `@uniplate/contracts/client`，由 `check-import-boundaries` 禁止根入口与 `./server` 进入前端依赖图。

这是 #156 评估后的刻意选择，工作区级约定见 [README.md 的开发约定](README.md#开发约定)。若未来要改为 `dist` 制品 exports（如独立发布或被外部消费），必须同时迁移三个包的构建与 watch、开发/测试/类型检查解析方式、发布流程，并更新本约定、README 与门禁，不能只改 `exports`。

## TypeScript 配置与 project references 约定

所有工作区主 `tsconfig`（两个 app、四个 package 与根 `tests`）必须继承根 `tsconfig.base.json`；运行环境差异留在各自配置中。路径别名只在对应 app 的 `tsconfig.json` 的 `compilerOptions.paths` 定义（`admin-web` 的 `@/*`、`@test/*` 与 `admin-api` 的 `@/*`），Vite/Vitest 配置通过 `scripts/lib/tsconfig-aliases.mjs` 从该处派生，禁止在构建/测试配置里再写一份 `alias`。

当前不启用 `composite` 与 project references：内部包保持 #156 的源码级 exports，由 app bundler 与测试/类型检查直接消费源码，不生成包级 `dist`/`.d.ts`。`composite` 会强制引入声明产物与 `.tsbuildinfo`，project references 还要维护逐包构建顺序与源码/声明两套解析，与现有单源码管道冲突。若未来改为 `dist` exports、开始发布内部包或类型检查成为瓶颈，再一并评估并迁移。

## 前端构建期环境变量与 Turbo 缓存

Vite 会在构建期把 `VITE_*` 内联进前端产物，因此它们必须进入 Turborepo 的缓存哈希：`turbo.json` 的 `build.env` 用 `VITE_*` 通配符统一覆盖当前与未来新增的前端构建期变量，不要移除或改成只列单个变量。新增非 `VITE_` 前缀的构建期环境变量时，也必须显式加入 `tasks.build.env`（或 `globalEnv`）。可用不同 `VITE_API_BASE_URL` 执行 `pnpm exec turbo run build --dry=json`，确认 `admin-web#build` 的 hash 不同。

`VITE_API_BASE_URL` 等前端变量只在构建期生效（由 Vite 内联，运行时容器环境变量无效）：本地开发复制 `apps/admin-web/.env.example` 为 `.env.local` 后修改；Docker 构建用 `--build-arg VITE_API_BASE_URL=...`；生产 compose 从 `.env.prod` 读取同名变量透传为 build arg，修改后需 `--build` 重建镜像。

## 代码格式化与编辑器配置

- 根 `.editorconfig` 描述编辑器层面的默认约定：UTF-8、LF、2 空格缩进、文件末尾空行；Markdown 例外，保留行尾空格（硬换行语义）。VS Code 需安装 [`.vscode/extensions.json`](.vscode/extensions.json) 推荐的 EditorConfig 扩展才会读取它。
- Prettier 目前只在前端 `apps/admin-web` 强制：共享根 `.prettierrc.json` / `.prettierignore`，该包的 `lint` 也会执行 `prettier --check`。
- 根 `pnpm format` / `pnpm format:check` **只覆盖前端**，等价于 `pnpm -F admin-web format` / `format:check`。`apps/admin-api` 与 `packages/*` 仍以 ESLint + `tsc` 为准，尚未接入 Prettier；不要在根目录直接跑 `prettier --write .`，那会对后端与文档产生大量无关重排。
- 新克隆用 VS Code 打开时会提示安装推荐扩展：Prettier、ESLint、EditorConfig、Prisma、Playwright、Vitest、Tailwind CSS、Docker。

## 提交规范

使用 Conventional Commits，描述用中文，例如：

```text
fix(auth): 修复刷新令牌并发失效
feat(web): 用户列表支持批量禁用
```

PR 标题沿用同一格式（合并提交会保留它，squash 合并还会带上描述），CI 的 `pr-metadata` 作业会校验：

- type 必须在 `build`、`chore`、`ci`、`docs`、`feat`、`fix`、`perf`、`refactor`、`revert`、`style`、`test` 之内；
- scope 可选，存在时只能是小写 slug（字母、数字、`.`、`_`、`/`、`-`），例如 `fix(auth)`、`chore(deps-dev)`；
- 描述用中文，整行不超过 100 个字符；机器人账号（如 Dependabot）开的 PR 豁免中文要求；
- `feat/`、`fix/` 分支的 PR 描述必须关联 issue，写 `Closes #123`（`Fixes #123`、`Resolves #123` 同样会被 GitHub 识别）。

本地可先用 `pnpm check:pr-metadata -- --title 'fix(auth): 修复登录' --body 'Closes #1' --branch fix/1-login` 自查。

## 密钥扫描

仓库自带 gitleaks 配置（`.gitleaks.toml`）与 pre-commit 钩子（`.githooks/pre-commit`）：

```bash
brew install gitleaks   # 也可 go install github.com/gitleaks/gitleaks/v8@latest
```

新克隆执行 `pnpm install` 后，根 `prepare` 脚本（`scripts/install-git-hooks.mjs`）会自动执行 `git config core.hooksPath .githooks`。已有 `core.hooksPath`（例如 husky）时脚本保留原值，需要启用本仓库钩子时再手动覆盖：

```bash
git config core.hooksPath .githooks
```

钩子采用 **fail-closed**：未安装 gitleaks 时会直接阻止提交，不会静默跳过，并打印可复制的安装命令。请先安装 gitleaks（如 `brew install gitleaks`，或参考[上游安装说明](https://github.com/gitleaks/gitleaks#installing)）后重试。

- 本地提交：钩子对暂存区执行 `gitleaks git --pre-commit --staged --redact --config .gitleaks.toml`。
- 应急跳过本地钩子：`git commit --no-verify`；CI 仍会扫描，不要依赖它提交凭据。
- CI：必需的 `unit` 作业内置 gitleaks 扫描（action 按 SHA 固定、gitleaks 版本固定），命中密钥会让 `unit` 失败并阻止 PR 合并。
- 手动扫描工作区 / 全历史：`gitleaks dir . --redact` / `gitleaks git --redact --config .gitleaks.toml`。

## 依赖漏洞与供应链

- `unit` 作业在安装依赖后执行 `pnpm audit --audit-level high`：任一 workspace 依赖（生产与开发）出现 high / critical 已知漏洞时失败。
- `actions/dependency-review-action` 暂未接入：Dependency Graph 已可用，但它的 PR 增量审查与上述 `pnpm audit` 门禁重叠，且仓库暂无许可证合规要求；需要许可证白名单或只拦截 PR 新增依赖时再启用。
- Dependabot 每周检查 `github-actions`、`docker` 与根目录 `npm`（pnpm workspace / `pnpm-lock.yaml`），并已启用 security updates（漏洞依赖自动开修复 PR）；Actions 与镜像的固定校验见 `pnpm check:pinning`。
- CodeQL 默认设置已启用（公共仓库免费），PR 与 `main` 推送会自动分析 JS/TS 与 Actions 工作流；它不是必需的合并检查，结果见 Security → Code scanning。

## 合并前检查

### 覆盖率阈值（棘轮）

`coverage-thresholds.json` 是门禁地板，不是测试目标：

- 全局阈值与 `criticalFiles` 阈值**只能上调，不能下调**。实测值下降时补测试或调整实现，不要为了变绿降低门槛。
- 调整阈值前先重跑覆盖率（`pnpm test:api:cov && pnpm test:web:cov`），以最新实测值为准留小幅余量（通常 1–2 个百分点；已达成 100% 的核心文件可直接钉在 100）。PR 描述记录调整前后的阈值与实测值，并同步更新 `baseline` 日期。
- `criticalFiles` 条目必须同时配置 `lines` 与 `branches` 阈值（必要时再加 `functions` / `statements`），不能只设行阈值。
- 源码修改后必须重跑覆盖率，`pnpm check:coverage` 会拒绝早于源码修改的产物。

一次性跑全套门禁（需要已安装依赖）：

```bash
pnpm test:scripts && pnpm -F @uniplate/database test && pnpm check:structure \
  && pnpm check:migrations && pnpm check:docs && pnpm lint && pnpm check:test-types && pnpm build \
  && pnpm test:api:cov && pnpm -F admin-api test:integration \
  && pnpm test:web:cov && pnpm merge:coverage && pnpm check:coverage
```

覆盖率门禁消费合并结果：`test:api:cov` 与 `test:integration` 产出原始覆盖率后，必须运行 `pnpm merge:coverage` 生成 `coverage/merged/<包>/`，再由 `pnpm check:coverage` 校验并检测过期产物；CI 中由 `unit` 作业上传单测覆盖率、`integration` 作业上传集成覆盖率，独立的 `coverage` 作业（`needs: [unit, integration]`）下载两边产物后合并并校验。

需要真实 DB / Redis 的门禁（`check:db-catalog`、`check:schema-drift`、`check:openapi`、集成测试、E2E、security / performance / accessibility、视觉回归）先 `docker compose up -d` 并完成 migrate / seed。

### CI 作业与分支保护

`.github/workflows/ci.yml` 在 push 到 `main` 与 PR 时运行 8 个作业：

| 作业 | 作用 |
| --- | --- |
| `pr-metadata` | 校验 PR 标题符合 Conventional Commits（中文描述），`feat/` `fix/` 分支必须带 `Closes #N` |
| `integration` | 集成测试并上传集成覆盖率 |
| `unit` | 全量门禁（不依赖其它作业，上传单测覆盖率产物） |
| `coverage` | `needs: [unit, integration]`，下载两边覆盖率后合并并执行 `pnpm check:coverage` |
| `e2e` | E2E 冒烟（`pnpm test:e2e:smoke`）与关键路径（`pnpm test:e2e:critical`） |
| `perf` | 性能 smoke（`pnpm test:perf:smoke`，k6 1 VU 30s）；非必需检查，失败不阻塞合并 |
| `visual` | 在固定 Playwright 容器内执行视觉回归，失败时上传截图差异产物 |
| `docker` | 镜像启动冒烟（`scripts/docker-smoke.sh`）与滚动重启零 5xx 验证（`scripts/rolling-restart-check.sh`） |

分支保护的必需状态检查为 `pr-metadata`、`unit`、`integration`、`coverage`、`e2e`、`visual`、`docker`（strict，要求分支已同步），且 `enforce_admins=true`、禁止强推与删除。`docker` 是唯一验证「生产镜像能起来 + `/health` 可达 + 滚动重启零 5xx」的链路，改 Dockerfile、依赖或环境变量时即使镜像起不来也不能被合入（#380）。该作业本就在每个 PR 上运行，设为必需不增加 CI 耗时；也正因如此工作流不能加 `paths` 过滤，否则未命中的 PR 会一直缺少必需上下文。`coverage` 单独成作业后 `unit` 不再串行等待 `integration`，但覆盖率不合规仍会阻断合并（#387）。流程：推分支 → 开 PR → 等 `pr-metadata`、`unit`、`integration`、`coverage`、`e2e`、`visual`、`docker` 全部变绿 → 合并；`main` 不能直接 push。

变异测试不进入合并前必跑门禁：试点配置在 `.github/workflows/mutation.yml` 每日夜间运行（也可 `workflow_dispatch` 手动触发），本地用 `pnpm test:mutation`（或按包 `pnpm test:mutation:server-core` / `:system-core` / `:admin-web`）复跑；阈值与当前等价存活变异说明见 [tests/mutation/README.md](tests/mutation/README.md)。

按改动类型至少额外跑：

| 改动 | 必须跑 |
| --- | --- |
| controller / 包导出 | `pnpm check:structure` |
| Markdown 文档引用 | `pnpm check:docs`（相对链接、锚点与反引号中的 `.md` 路径必须存在） |
| DTO / OpenAPI | `pnpm gen:swagger && pnpm check:api-types` |
| 数据库迁移 | `pnpm check:migrations`（大表重写、非并发索引、非 `NOT VALID` 约束会被拦截）；大表索引需登记到 `packages/database/scripts/lib/prebuild-indexes.mjs`，由迁移入口在部署前自动并发预建 |
| 前端页面 / 组件 | `pnpm -F admin-web test` + 相关 E2E；影响布局或样式时再跑 `pnpm test:visual` |
| API 生产代码 | `pnpm -F admin-api typecheck` 等三个包的类型检查 |

E2E 首次运行前执行 `pnpm test:e2e:setup`；本地每次运行前会自动重置 / seed `uniplate_e2e` 测试库并 FLUSH Redis db1，不影响开发库。

Playwright 浏览器缺失时执行 `pnpm test:e2e:install`：浏览器装在项目内 `playwright/.cache/ms-playwright`（已被忽略），E2E 脚本会自动使用；未安装时沿用默认全局缓存。

CI 的 `e2e` 作业会依次执行 `pnpm test:e2e:smoke`（冒烟）与 `pnpm test:e2e:critical`（关键路径），并在结束后（即使测试失败）用 `node scripts/e2e-flaky-report.mjs --all` 把多份报告的 flaky 摘要写入 Job Summary、上传 `e2e-playwright-reports` artifact。本地在 `pnpm test:e2e` 后运行 `pnpm test:e2e:flaky`（仅读本轮 `e2e/results.json`）即可生成摘要；聚合并行 shard 或 CI 目录时用 `--all`。指标口径、阈值与查看位置见 [tests/e2e/README.md](tests/e2e/README.md)。新增或修改认证、会话、权限、核心 CRUD 主流程与关键导航用例时，请按该文档的 `@critical` 判定标准打标签并同步清单。

视觉回归 `pnpm test:visual` 在固定 Playwright 容器（`docker/Dockerfile.visual`，基础镜像 digest、Playwright、Node 与 pnpm 版本均固定）中执行；CI 的 `visual` 作业运行同一命令。需要更新基线时先运行 `pnpm test:visual:update`，候选截图只写入被忽略的 `test-results/visual/snapshots/`，不会直接覆盖已提交基线。必须按 [tests/visual/README.md](tests/visual/README.md) 审查后再复制到 `tests/visual/*-snapshots/` 并重跑 `pnpm test:visual`；不要让截图断言在 CI 中静默跳过，也不要直接提交新截图。

## PR 检查清单

- [ ] 变更范围单一，PR 描述说明「为什么改」与验收方式
- [ ] 新增 / 修改的行为有测试覆盖
- [ ] 已跑相关包单测与门禁
- [ ] 涉及数据库迁移时说明回滚方案
- [ ] 未提交任何 `.env`、密钥或本地配置

## Issue

- Bug 与功能请求请使用仓库的 issue 模板，附上复现步骤与环境信息。
- 安全问题不要开公开 issue，请按 [SECURITY.md](SECURITY.md) 私下报告。

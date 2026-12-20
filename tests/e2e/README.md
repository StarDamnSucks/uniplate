# E2E 关键路径（`@critical`）清单与判定标准

> 关联：#324

## 执行方式

- **CI**：[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) 的 `e2e` 作业在「E2E 冒烟」之后执行「E2E 关键路径（@critical）」，运行 `pnpm test:e2e:critical`（Playwright `--grep @critical`）。`e2e` 是分支保护的必需检查，关键路径用例失败会让 PR 变红。
- **本地**：`pnpm test:e2e:critical`。首次运行前需 `pnpm test:e2e:setup` 并执行 `pnpm test:e2e:install`；命令会先重置 / seed `uniplate_e2e` 测试库并清空 Redis db1。
- **完整套件**：`pnpm test:e2e` 仍走本地 / 并行分片，不整体并入 CI。

## Flaky 统计与观测

E2E 每次运行会在 `playwright-report/e2e*/results.json` 写入 JSON 报告，HTML
报告位于同一目录。`pnpm test:e2e` 后执行一条命令即可查看本次运行的摘要：

```bash
pnpm test:e2e:flaky
# 聚合所有 e2e* 目录（CI 的冒烟 + 关键路径，或本地并行 shard）
node scripts/e2e-flaky-report.mjs --all
# 也可显式指定报告/运行目录
node scripts/e2e-flaky-report.mjs playwright-report/e2e-shard-*/results.json
```

默认命令只读取本轮标准目录 `playwright-report/e2e/results.json`，不会把旧分片或
CI 目录的残留报告混入；`--all` 会按用例身份合并多份报告，同一用例只计一次。
并行分片（`E2E_SHARD_INDEX`）使用 `e2e-shard-N`；若同时以 `E2E_REPORT_DIR`
指定基础目录，会自动追加 `-shard-N`，避免各 shard 互相覆盖。
摘要同时输出到终端与 `playwright-report/e2e-flaky-summary.{json,md}`；设置
`GITHUB_STEP_SUMMARY` 时会追加到 Actions Job Summary。

指标口径：

- **用例总数 / 执行用例**：按文件 + 用例名 + 项目去重后的唯一用例数（跨报告
  状态优先级：失败 > flaky > 通过 > 跳过）；执行用例 = 总数 - 跳过数。
- **Playwright 重试次数**：`retry > 0` 的 attempt 数；flaky 列表为重试后通过的
  唯一用例，失败列表为最终仍失败的唯一用例。
- **flaky 率**：`flaky 唯一用例数 / 执行唯一用例数`，跳过用例不进入分母。
- **login-retry**：对每个 attempt 的 `results[].annotations` 中
  `type: "login-retry"` 计数并按文件 / 用例分布；不读取会被后续重试覆盖的
  测试级注解副本。`loginAs` 的重试策略本身不受本统计影响。
- **报告级错误**：Playwright JSON 顶层 `errors` 会展示并在摘要中标记为
  `unhealthy`；零用例或零执行用例标记为 `no-data`，CLI 以非零退出（摘要仍会
  先写出，保留诊断）。

阈值与查看位置：

- **硬门禁**：失败、flaky 或报告级错误 > 0 时摘要状态为 `unhealthy`；
  Playwright 已配置 `failOnFlakyTests: true`，重试后通过同样会让运行失败。
- **无数据保护**：用例总数为 0 或执行用例为 0 时状态为 `no-data`，不能当作
  健康成功。
- **告警线**：`login-retry >= 1` 或 `flaky 率 > 0%` 即需要排查。`login-retry`
  本轮只记为 `warning`，不新增失败门禁，先通过数据决定是否收紧。
- **当前看板位置**：GitHub Actions 的 `CI / e2e` 作业 **Job Summary**（每轮自动
  追加摘要）与同名作业的 **Artifacts → `e2e-playwright-reports`**（保留 14 天，
  含冒烟 / 关键路径的 JSON、HTML 与摘要）。当前不接外部时序看板，用历次
  workflow run 的 artifact 对比趋势。

## `@critical` 判定标准

`@critical` 表示「这条用例失败即说明核心功能不可用或存在安全回归，合并前必须守住」。新增或修改 E2E 用例时，命中以下任一类别即应加 `@critical` 标签（可与 `@smoke`、`@auth`、`@slow` 等叠加）：

1. **认证与会话**：登录、登出、会话恢复（刷新页面保持登录）、access token 过期自动刷新、登出或改密后旧凭证失效、首次登录强制改密等主流程。
2. **权限**：RBAC 放行与拒绝（无权限访问必须被拒绝）、数据范围隔离（越权数据不可见 / 不可操作）等权限边界主流程。
3. **核心 CRUD 主流程**：用户、角色、菜单、部门等核心资源的创建 → 编辑 → 删除主链路（以及关键的分页 / 搜索可用性），不含纯表单校验细节。
4. **应用关键导航 / 入口**：登录后进入主界面，以及通过主导航进入核心模块（用户、角色等）的入口可用。

**不应标 `@critical`**：纯展示或样式、表单校验提示、边缘 / 异常防御、可访问性、响应式、性能等。它们仍由对应标签与完整套件覆盖，但不作为合并前必须守住的最小关键路径。

维护规则：

- 新增关键路径用例时，在用例 options 的 `tag` 数组加入 `"@critical"`，并在本文件「当前清单」中补一行。
- 同一关键路径用一条用例覆盖完整链路，不重复铺多条；`@critical` 用例应稳定、可重复执行，避免依赖共享状态。
- 摘掉 `@critical` 标签或删除用例时，同一 PR 内更新本清单并说明原因。
- CI 只执行带 `@critical` 标签的用例，标签漏打等同于该路径不在 CI 保护范围内。

## 当前清单（8 条）

| 文件 | 用例 | 覆盖的关键路径 |
| --- | --- | --- |
| [`tests/e2e/auth.spec.ts`](./auth.spec.ts) | 登录成功跳转到仪表盘 | 认证：管理员登录并跳转到仪表盘 |
| [`tests/e2e/auth.spec.ts`](./auth.spec.ts) | 登出返回登录页 | 认证：退出登录并回到登录页 |
| [`tests/e2e/auth-advanced.spec.ts`](./auth-advanced.spec.ts) | 刷新页面后保持登录状态 | 会话：刷新页面后恢复会话 |
| [`tests/e2e/auth-advanced.spec.ts`](./auth-advanced.spec.ts) | 业务请求 401 后自动刷新并重试成功 | 会话：access token 过期后自动刷新并重放请求 |
| [`tests/e2e/auth-session.spec.ts`](./auth-session.spec.ts) | 登出后 access token 与 refresh token 均失效 | 会话安全：登出后旧凭证立即失效 |
| [`tests/e2e/auth-session.spec.ts`](./auth-session.spec.ts) | 首次登录强制改密 → 改密后旧密码和旧 token 均失效 | 密码生命周期：强制改密及改密后旧凭证失效 |
| [`tests/e2e/navigation.spec.ts`](./navigation.spec.ts) | 点击侧边栏导航到用户管理 | 导航：进入用户管理模块 |
| [`tests/e2e/navigation.spec.ts`](./navigation.spec.ts) | 点击侧边栏导航到角色管理 | 导航：进入角色管理模块 |

## 已知缺口

判定标准包含权限与核心 CRUD 主流程，但当前 `@critical` 仅覆盖认证、会话与两条主导航；RBAC / 数据范围，以及用户、角色、菜单、部门 CRUD 主流程尚未标记 `@critical`。补充或调整这些用例时按上述标准加标签并更新本清单；在此之前，完整套件仍是这些路径的回归手段。

## 认证 fixture 与共享会话（#329）

- **默认已登录的 spec**：从 [`./fixtures/auth`](./fixtures/auth.ts) 导入 `test`，不再在 `test.beforeEach` 里调用 `loginAs()`。每个用例仍使用独立的 `BrowserContext`，但管理员共享会话在同一个 Playwright worker 内只登录一次（[`helpers/admin-session.ts`](./helpers/admin-session.ts)）。
- **复用方式**：共享会话用独立的 `APIRequestContext` 持有管理员 Cookie，并通过拦截浏览器上下文的 `/api/auth/refresh` 下发访问令牌；Refresh Token 只由共享会话自己轮换，不会把旧 token 发给后端触发复用检测。
- **单会话策略**：共享会话只存在于当前 worker 进程内存，不落盘、不跨 shard / worker；`apiLogin()` / `loginViaApi()` / `loginAs()` 的默认管理员分支复用同一会话，其他账号仍真实登录。
- **仍需显式登录**：登录页 / 登录失败 / 登出 / 切换用户等场景继续从 [`./fixtures/base`](./fixtures/base.ts) 导入并调用 `loginAs()` / `tryLogin()`；`auth*`、`data-scope`、`rbac-permissions`、`keyboard-accessibility` 等 spec 保持原行为。

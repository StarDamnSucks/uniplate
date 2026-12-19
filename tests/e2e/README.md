# E2E 关键路径（`@critical`）清单与判定标准

> 关联：#324

## 执行方式

- **CI**：[`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) 的 `e2e` 作业在「E2E 冒烟」之后执行「E2E 关键路径（@critical）」，运行 `pnpm test:e2e:critical`（Playwright `--grep @critical`）。`e2e` 是分支保护的必需检查，关键路径用例失败会让 PR 变红。
- **本地**：`pnpm test:e2e:critical`。首次运行前需 `pnpm test:e2e:setup` 并执行 `pnpm test:e2e:install`；命令会先重置 / seed `uniplate_e2e` 测试库并清空 Redis db1。
- **完整套件**：`pnpm test:e2e` 仍走本地 / 并行分片，不整体并入 CI。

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

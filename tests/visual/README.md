# 视觉回归

视觉回归采用固定容器方案（#334 方案 A）：Chromium、字体、Node 与 pnpm 都由
`docker/Dockerfile.visual` 固定，CI 与本地执行同一套容器内测试，不再依赖
宿主机 macOS 的截图基线，也不存在 CI 下跳过截图断言的开关。

## 运行

前置条件：Node 26、pnpm 11、Docker daemon 已启动，且本机 PostgreSQL / Redis
测试服务可访问（本地通常先执行 `docker compose up -d`）。

```bash
pnpm test:visual
```

脚本 `scripts/visual-test.mjs` 会：

1. 基于 `docker/Dockerfile.visual`（Playwright 官方 `v1.61.1-noble` digest、
   Node 26.15.0、pnpm 11.8.0）构建固定镜像，并按宿主机原生架构选择
   `linux/amd64` 或 `linux/arm64`。
2. 把当前 worktree 中 git 跟踪的、以及未被忽略的未跟踪文件复制到临时上下文；
   容器内重新安装冻结依赖，重置独立的 `uniplate_e2e` 数据库并启动 API / Web。
3. 执行 `tests/visual/playwright.config.ts` 的全部截图断言（3 个用例，包含登录页
   浅色 / 深色与仪表盘）。容器通过 `host.docker.internal` 连接宿主机的测试
   PostgreSQL / Redis；默认分别使用 `uniplate_e2e` 与 db1。

容器内真实执行断言：不再设置 `ignoreSnapshots`，也不会因为 `CI` 环境变量而跳过。
失败时 `test-results/visual/artifacts/` 会保留 actual / diff / trace，供本地排查；
CI 的 `visual` 作业会同时上传这些失败产物。

可用 `VISUAL_E2E_DATABASE_URL` / `VISUAL_E2E_REDIS_URL` 覆盖测试目标（也可使用
`E2E_DATABASE_URL` / `E2E_REDIS_URL`）；指向 remote 地址时必须显式设置
`E2E_ALLOW_REMOTE_DB=1` / `E2E_ALLOW_REMOTE_REDIS=1`，重置目标仍受
`tests/shared/e2e-target.mjs` 的测试库与 Redis db 守卫约束。

## 基线为何不带平台后缀

基线统一在固定 Linux 容器中由 Playwright 自身生成，不依赖宿主机浏览器或系统字体，
因此 `snapshotPathTemplate` 不需要 `-darwin` / `-linux` 平台后缀。请不要在宿主机
直接运行 `tests/visual/playwright.config.ts` 来生成或更新截图；宿主机环境差异造成的
整片变红不是更新基线的理由，应通过 `pnpm test:visual` 或 CI 的 `visual` 作业复现。

## 何时更新基线

只有**有意的、已经评审通过的 UI 变更**才允许更新，例如：

- 已确认的布局、配色、字体、间距或组件样式调整；
- 需求明确要求的页面结构变化；
- 固定容器内升级浏览器 / Playwright / 运行时后产生的、经确认的渲染变化。

以下情况**不得**更新基线，应先修复原因：

- 无意变更导致截图变红；
- 只是宿主机环境差异（系统、字体、浏览器版本）造成的差异；
- 动态数据（时间、用户名、随机内容）未遮蔽导致的抖动；应改用 `mask` 或稳定测试数据；
- 不能解释的 CI 偶发失败。

## 更新与审查流程

1. 作者在固定容器内生成候选：

   ```bash
   pnpm test:visual:update
   ```

   候选截图写入被 git 忽略的 `test-results/visual/snapshots/`，**不会修改仓库里已
   提交的基线**；脚本结束时只提示路径。

2. 作者逐张对比 `tests/visual/*-snapshots/` 与新候选，确认为有意变更。PR 描述中
   写明变更原因、影响的页面，并附上更新前后的截图或可核对的差异说明。

3. 作者人工把确认后的候选复制到对应的 `tests/visual/*-snapshots/` 目录，然后
   重跑 `pnpm test:visual`（或等待 CI `visual` 作业）确认在新的基线上通过。

4. 由**另一位仓库维护者 / PR 审查人**审查基线变更本身（不能只审查代码），确认
   截图变化与 PR 所述 UI 变更一致且没有掩盖回归后才能合并。不要直接把
   `test-results/visual/snapshots/` 的新截图提交了事，也不要绕过审查更新基线。

CI 的 `visual` 作业在 PR 与 push 到 `main` 时都会执行 `pnpm test:visual`；截图
断言失败会让作业变红并阻断必需检查。

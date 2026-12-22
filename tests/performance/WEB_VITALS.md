# Web Vitals 采集与性能预算

对应 issue #415：前端采集 Core Web Vitals（LCP / INP / CLS）并上报，CI 对关键
页面设置性能预算，首屏 LCP 目标 ≤ 2.5s。

## 目标与预算

预算维护在 [`web-vitals-budget.json`](./web-vitals-budget.json)，阈值采用
Core Web Vitals 的 good 标准；任一指标超限 `pnpm test:web-vitals` 即失败。

| 页面                 | 场景                                 | LCP      | INP     | CLS   |
| -------------------- | ------------------------------------ | -------- | ------- | ----- |
| `/auth/login`        | 未登录直接访问                       | ≤ 2500ms | ≤ 200ms | ≤ 0.1 |
| `/dashboard/default` | 已登录整页刷新（会话恢复首屏）       | ≤ 2500ms | ≤ 200ms | ≤ 0.1 |
| `/system/users`      | 已登录整页刷新，等待用户列表首屏数据 | ≤ 2500ms | ≤ 200ms | ≤ 0.1 |

`sampleCount` 为 3：每个页面使用独立浏览器上下文采样 3 次，逐指标取**中位数**
与预算比较，降低单次 CI 调度抖动导致的误报；指标持续回归时中位数仍会超限。

## 采集口径

`web-vitals.spec.ts` 用 Playwright 启动真实 Chromium，访问 `vite preview`
提供的**生产构建产物**（先执行 `pnpm -F admin-web build`，不是 dev server），
通过 `page.addInitScript` 注册 `PerformanceObserver`：

- **LCP**：`largest-contentful-paint` 最后一次候选的 `startTime`（毫秒）；
- **CLS**：`layout-shift` 中 `hadRecentInput` 为假的累计值；
- **INP**：`event` timing（`durationThreshold: 16`）按 `interactionId` 分组取
  最大 `duration`（毫秒），对应每页执行的一次真实交互：
  - 登录页点击「显示密码」；
  - 工作台点击主题切换；
  - 用户页点击「新建用户」打开对话框。

认证页先通过 API 登录写入 Cookie，再整页 `goto`，因此覆盖的是真实的
`refresh → /auth/me 与菜单树并行 → 首屏渲染` 路径，而不是 SPA 内跳转。
等待首屏核心内容可见后停留 500ms 再读取 LCP/CLS，随后触发交互并读取 INP。

测试报告写入 `test-results/web-vitals/report.json`（采样、中位数与逐项判定），
CI 的 `e2e` 作业会随 `e2e-playwright-reports` artifact 上传。

## 基线记录

### 本地基线（2026-12-22）

- 机器：macOS，Apple M1 Max（10 核 / 64 GB）
- 运行时：Node v26.3.1、pnpm 11.8.0、Playwright Chromium 1.61.1
- 环境：本机 PostgreSQL 16 / Redis 7.4，API 为 ts-node dev server，Web 为
  `vite preview` 生产构建，非 CI runner，未做 CPU 隔离
- 页面与采样：每个页面 3 次独立上下文，表中为中位数

| 页面                 | LCP   | INP  | CLS   | 结论 |
| -------------------- | ----- | ---- | ----- | ---- |
| `/auth/login`        | 108ms | 40ms | 0     | 通过 |
| `/dashboard/default` | 420ms | 48ms | 0.012 | 通过 |
| `/system/users`      | 428ms | 80ms | 0.012 | 通过 |

同机同构建的采样明细见当次 `test-results/web-vitals/report.json`（`/dashboard/default`
与 `/system/users` 的 CLS 中位数约 0.012，远低于 0.1 预算）。绝对数字只用于
同环境回归对比，不能直接与其他机器或 CI runner 横向比较；预算仍按 CWV good
阈值设定，不因本机很快而放宽。CI 首次运行后的中位数记录在本节下方（如与本地
差异较大，先排查 runner 资源与构建产物，再评估是否需要调整）。

### CI 基线（2026-12-22，PR #430 的 `e2e` 作业）

- Runner：GitHub Actions `ubuntu-latest`（2 核 / 7 GB），Node 26，Playwright Chromium 1.61.1
- 环境：`uniplate_e2e` 库 + Redis db1，API 为 ts-node dev server，Web 为 `vite preview` 生产构建
- 采样：每个页面 3 次独立上下文，表中为中位数；`e2e` 作业 3m39s 内通过，`report.json` 随 artifact 留存

| 页面                 | LCP   | INP  | CLS   | 结论 |
| -------------------- | ----- | ---- | ----- | ---- |
| `/auth/login`        | 160ms | 24ms | 0     | 通过 |
| `/dashboard/default` | 496ms | 32ms | 0.005 | 通过 |
| `/system/users`      | 504ms | 56ms | 0.012 | 通过 |

CI runner 比本地 M1 Max 慢，但 LCP 仍远低于 2.5s 预算；CI 与本地使用同一份
预算文件，不因 runner 差异放宽阈值。

## 本地运行

```bash
# 需要本机 PostgreSQL / Redis 已启动（docker compose up -d postgres redis）
pnpm test:web-vitals
```

该命令会先构建前端、重置/seed 独立 `uniplate_e2e` 库（`scripts/e2e-reset.mjs`，
不会动开发库），再启动 API 与 `vite preview` 并运行 Playwright。运行前需停止
占用 8080/8081 端口的开发服务；首次运行需要
`pnpm test:e2e:install` 安装 Chromium。

## CI 门禁

`.github/workflows/ci.yml` 的 `e2e` 作业（分支保护必需检查）在关键路径 E2E 之后
执行 `pnpm test:web-vitals`。任一页面任一指标的中位数超过预算，测试即失败，
整个 `e2e` 检查变红并阻断合并；`report.json` 随 `e2e-playwright-reports`
artifact 留存 14 天。预算判定逻辑在 `tests/shared/web-vitals-budget.mjs`，
`scripts/__tests__/web-vitals-budget.test.mjs` 覆盖超限判失败、预算文件结构与
CI 步骤存在性。

## 生产数据链路

1. `apps/admin-web/src/main.tsx` 仅在生产构建调用 `initWebVitals()`；
   `web-vitals` 的 `onLCP` / `onINP` / `onCLS` 在指标稳定（首次交互、页面隐藏
   或卸载）时回调。
2. 指标名转为小写，路由经 `resolveWebVitalRoute()` 归一化到
   `@uniplate/contracts` 的固定白名单（未知路径 → `/other`），避免动态路径放大
   label 基数。
3. `services/web-vitals.ts` 用 `fetch(..., { keepalive: true })` 匿名上报到
   `POST /api/metrics/web-vitals`（API 路径 `/metrics/web-vitals`），不依赖认证
   或 CSRF；上报失败静默忽略，不影响页面。
4. 后端 `MetricsController.reportWebVital()` 校验 DTO 白名单后写入
   `MetricsService` 的三个 Prometheus 直方图：
   - `web_vitals_lcp_seconds{route}`（毫秒换算为秒）
   - `web_vitals_inp_seconds{route}`（毫秒换算为秒）
   - `web_vitals_cls{route}`（无量纲）
5. `web-vitals.spec.ts` 的最后一个用例在测试环境开启 `METRICS_ENABLED`，导航离开
   页面后轮询 `/metrics`，断言三类直方图都收到了非零样本，端到端守住「线上有
   数据」的链路（测试 Token 见 `tests/shared/e2e-env.ts`）。
6. `docker/monitoring/grafana/uniplate-dashboard.json` 的 `Uniplate API 概览`
   已增加按路由的 LCP/INP/CLS P75 面板；查询示例见
   [`docker/monitoring/README.md`](../../docker/monitoring/README.md#web-vitals浏览器体验指标)。

**线上有数据的前提**：API 设置 `METRICS_ENABLED=true` 与 `METRICS_TOKEN`
（与抓取 `/metrics` 的前提相同），并由 Prometheus 抓取。未开启指标端点时上报
仍返回 202，但采样会被丢弃，不会累计也不暴露。匿名端点仅接受白名单指标名与
路由、数值范围 0–600000，并受全局限流与路由级 60 次/分钟/IP 限流约束。

## 调整预算

- 不要为了让门禁变绿直接放宽阈值；先查清回归来源（体积、会话恢复串行、字体、
  布局偏移、交互重渲染等），优先优化。
- 确需调整时同时修改 [`web-vitals-budget.json`](./web-vitals-budget.json) 与本
  文档的预算/基线，并在 PR 描述写明原因与同环境对比数据。
- 收紧阈值可直接改小；调整后本地跑一次 `pnpm test:web-vitals` 验证。
- 新增关键页面时，在 `web-vitals.spec.ts` 的 `SCENARIOS` 增加就绪/交互场景，
  在预算文件与本节补齐条目；路由标签需先加入
  `packages/contracts/src/web-vitals.ts` 的白名单。

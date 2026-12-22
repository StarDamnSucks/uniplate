# 首屏体积预算

首屏体积直接决定登录后的第一屏等待时间。本文件定义预算数值与**测量口径**，
`scripts/check-web-bundle-budget.mjs` 按同一口径在本地和 CI 执行门禁（#410）。

## 测量口径

| 项目       | 口径                                                                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 首屏资源   | `dist/index.html` 中 `rel="modulepreload"` 的 JS、`rel="stylesheet"` 的 CSS，以及所有带 `src` 的 `<script>`（入口 module 等同步脚本；内联主题脚本不计请求） |
| 体积       | 文件原始字节经 gzip（`node:zlib` 默认压缩级别）后的字节数，不取 Vite 控制台的取整值                                                                         |
| 首屏请求数 | 上述资源去重后的文件数（同一 URL 只算一次）                                                                                                                 |
| 路由 chunk | `dist/.vite/manifest.json` 中 `isDynamicEntry: true` 的 chunk **自身文件**（含路由页面与懒加载组件），不含它静态导入的共享 chunk                            |

只看首屏 preload 集合，不看全部产物：懒加载路由 chunk、sourcemap、字体等不在首屏预算内
（Geist latin woff2 的 `<link rel="preload">` 不计入首屏资源集合与请求数），
懒加载 chunk 由下方的单 chunk 预算兜底。`dist/stats.html` 是分析报告，不算首屏资源。

## 预算

数值维护在 [`bundle-budget.json`](./bundle-budget.json)，实测基线为 2026-12-22
（#415 内联主题脚本并新增 web-vitals 采集后）。

| 指标           | 预算    | 实测基线                                     | 余量   |
| -------------- | ------- | -------------------------------------------- | ------ |
| 首屏 JS        | 225 KiB | 208.7 KiB                                    | 约 7%  |
| 首屏 CSS       | 20 KiB  | 17.2 KiB                                     | 约 14% |
| 首屏请求数     | 18      | 15                                           | 3 个   |
| 单个路由 chunk | 60 KiB  | 7.6 KiB（`src/pages/system/users/page.tsx`） | 大     |

首屏 JS 没有直接采用 issue 里建议的 200 KiB：该建议基于 2026-12-18 的约 193 KiB，
之后又有合并让基线升到 206.3 KiB。按「先留约 10% 余量再收紧」的原则先设 225 KiB；
等首屏优化回 200 KiB 以下时，应同步把预算收紧到 200 KiB。CSS 与请求数同样先留余量。

## 本地使用

```bash
# 常规构建 + 预算门禁
pnpm -F admin-web build
pnpm check:web-bundle

# 生成 gzip 尺寸的 treemap 可视化报告（apps/admin-web/dist/stats.html）
pnpm -F admin-web build:analyze
```

`build:analyze` 等价于 `vite build --mode analyze`，除 `stats.html` 外产物与常规构建一致，
不影响 `dist/index.html` 的首屏资源集合。

## CI

`.github/workflows/ci.yml` 的 `unit` 作业在 `pnpm build` 之后执行 `pnpm check:web-bundle`。
`unit` 是分支保护的必需检查，超限会直接阻断合并。预算文件缺失、构建产物缺失、
`index.html` 引用的资源不存在同样按失败处理，避免门禁空转。

## 调整预算

- 只有产品需求确实需要时才放宽，并在 PR 描述里写明原因；同时修改
  [`bundle-budget.json`](./bundle-budget.json) 与本文件的表格。
- 收紧可直接改小；调整后跑一次 `pnpm -F admin-web build && pnpm check:web-bundle` 验证。
- 超限时优先优化而不是放宽：把页面/组件改为懒加载、拆分 vendor chunk、
  移除首屏不需要的依赖。可视化报告见 `pnpm -F admin-web build:analyze`。

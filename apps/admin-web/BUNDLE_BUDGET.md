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
字体子集由同一脚本单独校验（见下方「字体子集」）。

## 预算

数值维护在 [`bundle-budget.json`](./bundle-budget.json)，实测基线为 2026-12-22
（#415 内联主题脚本并新增 web-vitals 采集、#417 精确分块后；#419 收窄 Tailwind 源码扫描范围后
首屏 CSS 从 17.2 KiB 降至 17.0 KiB）。

| 指标           | 预算    | 实测基线                                     | 余量   |
| -------------- | ------- | -------------------------------------------- | ------ |
| 首屏 JS        | 200 KiB | 192.5 KiB                                    | 约 4%  |
| 首屏 CSS       | 20 KiB  | 17.0 KiB                                     | 约 15% |
| 首屏请求数     | 18      | 15                                           | 3 个   |
| 单个路由 chunk | 60 KiB  | 7.6 KiB（`src/pages/system/users/page.tsx`） | 大     |

首屏 JS 预算在 #410 初设 225 KiB；#415 加入 web-vitals 后基线为 208.7 KiB，
#417 按包名重新归组、把 `@tanstack`、`cmdk`、表单依赖划入独立懒加载 chunk 后
回落到 192.5 KiB，已按约定收紧到 200 KiB。CSS 与请求数同样先留余量。

## 第三方分块归属

`vite.config.ts` 用 Rolldown 原生 `codeSplitting.groups`（关闭
`includeDependenciesRecursively`）按实际 npm 包名归组，不依赖 node_modules 路径正则：

| chunk             | 包名归属                                                                                                                                    | 加载时机            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `vendor-react`    | `react`、`react-dom`、`react-router`、`react-router-dom`、`scheduler`                                                                       | 首屏                |
| `vendor-ui`       | `radix-ui`、`@radix-ui/*`、`@floating-ui/*`、Radix 传递依赖、`sonner`、`lucide-react`、`tailwind-merge`、`clsx`、`class-variance-authority` | 首屏                |
| `vendor-data`     | `axios`、`zustand`、`web-vitals`                                                                                                            | 首屏                |
| `vendor-tanstack` | `@tanstack/*`                                                                                                                               | 表格/虚拟列表懒加载 |
| `vendor-cmdk`     | `cmdk`                                                                                                                                      | 命令面板懒加载      |
| `vendor-form`     | `react-hook-form`、`@hookform/resolvers`、`zod`                                                                                             | 表单页懒加载        |

未命中的依赖仍由 Rolldown 自动分块；新增依赖时可运行 `pnpm -F admin-web build:analyze`
查看 `dist/stats.html`，确认首屏 chunk 归属与预算。

## 字体子集

界面为中文，本地打包的 Geist 只覆盖拉丁字符，中文回退到 PingFang / Noto 等系统字体。
[`src/styles/fonts.css`](./src/styles/fonts.css) 只声明 Geist / Geist Mono 的 latin 常规体
（`@fontsource-variable/*/files/*-latin-wght-normal.woff2`），不再引入
`@fontsource-variable/*` 的全量入口；`vite.config.ts` 的 `preloadLatinFonts` 只给这两个文件注入
`<link rel="preload" as="font" crossorigin>`。`font-mono` 在登录页副标题、修改密码页、
操作日志详情与用户/登录日志表格中有实际使用，因此保留 Geist Mono。

`pnpm check:web-bundle` 同时校验产物只包含这两个 latin woff2，且字体 preload
不指向未打包或重复的字体（#418）。2026-12-22 的对比：11 个 woff2 / 146,868 B（143.4 KiB）
→ 2 个 woff2 / 52,528 B（51.3 KiB），减少 9 个文件、94,340 B（约 64%）；
浏览器首屏仍只请求这两个文件（Geist 29.4 KiB、Geist Mono 23.1 KiB）。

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

# 变异测试试点（#331）

覆盖率只能证明代码被执行过，变异测试验证断言是否真的能发现问题。本试点使用 StrykerJS 10.1.1 + `@stryker-mutator/vitest-runner`，对 4 个关键文件先只报告、不阻断。

## 运行方式

```bash
# 全部试点文件（约 3 分钟）
pnpm test:mutation
# 只跑某个包
pnpm test:mutation:server-core
pnpm test:mutation:system-core
pnpm test:mutation:admin-web
```

报告生成在各包目录下，`reports/` 已加入 `.gitignore`：

- HTML：`reports/mutation/<包>/index.html`，可直接逐条查看每个变异（原代码、变异后代码、被哪些测试覆盖/杀死）
- JSON：`reports/mutation/<包>/mutation.json`，供脚本与 CI 消费

## 配置与阈值

- `stryker.base.mjs`：共用配置，`coverageAnalysis: "perTest"` 只运行覆盖到变异的测试；HTML/JSON/clear-text/progress 报告；`timeoutMS: 15000`
- `stryker.server-core.config.mjs` / `stryker.system-core.config.mjs` / `stryker.admin-web.config.mjs`：声明本包试点文件、Vitest 配置与报告路径
- 各包 `vitest.config.ts` 固定 `root: import.meta.dirname`，因此从仓库根通过配置引用也能正确解析 `setupFiles` 与 `include`
- 阈值：`high: 80`、`low: 70`、`break: null`（试点期只报告不阻断）；4 个试点文件目前均高于 high 线
- 依赖版本在根 `package.json` 的 devDependencies 中声明（仅根脚本使用，无需进入 catalog）；当前为 `^10.1.1`（受 `minimumReleaseAge` 3 天冷却策略约束，安装时解析到 10.1.1）

## 运行位置：夜间任务，不占用 PR 必跑门禁

新增 `.github/workflows/mutation.yml`：

- 每天北京时间 03:30（UTC 19:30）定时运行，也可通过 `workflow_dispatch` 选择 `all` / `server-core` / `system-core` / `admin-web` 手动触发
- 无需数据库 / Redis；`pnpm install --frozen-lockfile` 后运行变异测试
- 即使失败或分数低也会用 `if: always()` 上传 `reports/mutation/` 为 `mutation-reports` artifact（保留 14 天）
- 不属于分支保护的必需检查，不阻塞 PR；原因是变异测试成本明显高于单测，且试点阶段先报告不阻断

## 试点结果

| 文件 | 基线变异分数 | 修复后 | 说明 |
| --- | --- | --- | --- |
| `packages/server-core/src/infrastructure/prisma/extensions/audit-fields.extension.ts` | 24.22% | 96.88% | 124 killed / 4 survived / 0 no coverage；补齐 5 个 hook、部分审计字段模型、显式值、无上下文与无效 userId 等用例 |
| `packages/system-core/src/auth/auth-token.service.ts` | 67.23% | 100.00% | 177 killed；补齐 payload 全字段、绝对会话上限边界、错误码、旧 bcrypt 迁移、条件更新、`clearRefreshToken` 等断言 |
| `packages/system-core/src/rbac/data-scope.ts` | 82.17% | 92.36% | 145 killed / 12 survived；补齐 `mergeRoleScopes` 直接单测、scope 3 不展开子树、仅本人忽略残留部门、默认参数与非法 scope 等 |
| `apps/admin-web/src/lib/refresh-lock.ts` | 67.72% | 90.55% | 113 killed / 2 timeout / 11 survived / 1 no coverage；补齐计时器清理、稳定窗口、剩余过期轮询、TTL/fence、租约释放边界、403 重试、超时 deadline 等 |
| `packages/system-core` 汇总（2 个试点文件） | 74.25% | 96.41% | 322 killed / 12 survived |

## 剩余存活变异（均为等价/防御性变异）

### server-core · audit-fields.extension.ts（4）

- `73:7` `if (cached !== undefined) return cached` → `if (false)`：仅绕过模块级缓存，每次重算 DMMF，结果相同
- `79:23` `(model?.fields ?? [])` → `["Stryker was here"]`：空数组 fallback 被替换后经过 `.filter(AUDIT_FIELDS.has)` 仍为空集
- `79:5` `(model?.fields ?? []).map(...)` → 外层多加一对括号：表达式语义完全等价
- `84:3` 移除 `auditModelCache.set(modelName, fields)`：仅失去缓存，行为不变

### system-core · data-scope.ts（12）

- `70:25` `deptIds && deptIds.length > 0` 的条件真假/`>= 0` 变异：`[]` 与 `denyAll()` 结果都是 `{ deptId: { in: [] } }`
- `85:46` `d.ancestors || ""` 的 fallback 字符串：空祖先经过 Set 匹配不会命中任何 bigint 部门 ID
- `86:17` / `120:11` 去掉 `if (!ancestors) return false` 提前返回：空祖先继续走 Set 匹配结果仍为 false
- `163:12`–`163:87` `Number.isInteger(value) && value >= 1 && value <= 5` 的 7 个逻辑运算符/条件变异：非法值即使未先归一为 5，后续严格比较也不会被识别为 1–4 部门范围，最终仍按 5 或 fail-closed 处理

### admin-web · refresh-lock.ts（11 survived + 1 no coverage + 2 timeout）

- `80:13` / `81:5` `finally` 中重复的 `clearTimeout(timer)`：进入锁回调后已清除计时器，finally 清理在已超时/已完成路径上是冗余保护
- `88:19` / `89:33` 可用性探测 key/value 字面量：探测后立即移除，只影响内部探测键名/值
- `92:11` / `111:9` / `113:9` / `116:19`（2 个）：损坏租约读取分支的等价化简（catch 返回 undefined、字段 fallback 0 等，调用方按 falsy/0 处理结果一致）
- `136:9` `current?.owner`：`releaseLease` 整体包在 try/catch 中，`current` 为空时抛错也被吞掉，不改变「不删除租约」的行为
- `204:34` owner 随机后缀去掉 `.slice(2)`：只改变 owner 文本格式，不改变唯一性与释放校验逻辑
- `119:11` no coverage：`localStorage.getItem` 抛错时的 catch 块（返回 undefined 与返回 null 对调用方等价）
- 2 个 timeout 变异（`175:43` sleep 永不 resolve、`207:33` 清空等待循环体）是死循环/挂起类变异，Stryker 按 timeout 计为已杀死

## 维护约定

1. 新增试点文件：把文件加入对应 `stryker.*.config.mjs` 的 `mutate`，保持小范围、逐步扩大，不追求全仓覆盖
2. 看到存活变异先判断是否等价；能杀死的通过补断言或修正错误测试来杀死，不为提高分数写与行为无关的断言
3. 确认等价后在 PR/issue 记录原因；不要用 `// Stryker disable` 大面积屏蔽
4. 阈值当前只报告；等试点稳定后若需要阻断，建议先在夜间任务把 `break` 设为 70（而非加入 PR 必需的 `unit` 作业）

<!-- 标题用中文 Conventional Commits：fix(auth): 修复 xxx，不要写「修改了几个文件」 -->

## 变更说明

<!-- 说清「为什么」。背景、约束、取舍，不要复述 diff -->

## 关联条目

<!-- 合并后自动关闭 issue -->
Closes #

## 验证

<!-- 勾之前先真的跑过；没跑的项请写明原因，别静默留空 -->

- [ ] 对应包单测：`pnpm -F @uniplate/server-core test` / `-F @uniplate/system-core test` / `-F admin-api test` / `-F admin-web test`
- [ ] 相关 E2E（改了 API 行为或页面必跑）：`pnpm test:e2e` 或单条 `pnpm exec playwright test ...`
- [ ] `pnpm lint`
- [ ] 改 controller / 领域模块 / 包导出 → `pnpm check:structure`
- [ ] 改 DTO / OpenAPI → `pnpm gen:swagger && pnpm check:api-types`
- [ ] 改迁移 → `pnpm check:migrations`；含 `DROP`/`DELETE` 的破坏性迁移在 PR 描述里引用 preflight 结果与备份/恢复说明；改原生对象 → `pnpm check:db-catalog`；有已 migrate 的测试库时 → `pnpm check:schema-drift`（`DATABASE_URL` 指向 `uniplate_e2e` 等测试库）
- [ ] 改 API 生产代码 → `server-core`、`system-core`、`admin-api` 三个包 `typecheck`

## 风险与回滚

<!-- 是否碰迁移、缓存、权限、环境变量、单会话策略？出问题怎么退 -->

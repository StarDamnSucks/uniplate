# 运行时功能开关（Feature Flag）

不接入外部 SaaS 的轻量 feature flag：默认关闭，支持用户/角色白名单与按百分比灰度，配置持久化在 `sys_feature_flag`，写入后立即失效 Redis 缓存（`cache:feature-flags`，5 分钟 TTL；版本号 `cache:feature-flags:ver`；Redis 故障时降级为直接查库）。

- **评估规则**（`SysFeatureFlagService.isEnabled(flagKey, currentUser)` / `GET /sys-feature-flags/evaluate`）：未配置或总开关 `enabled=false` → `false`（所有调用方走旧路径）；`enabled=true` 时用户白名单或任一角色白名单命中 → `true`；否则对已登录用户按 `FNV-1a("flagKey:userId") % 100 < rolloutPercent` 稳定分桶（同一用户对同一开关始终得到同一结果），匿名用户不参与百分比灰度。
- **管理端**：系统管理 → 功能开关（`/system/feature-flags`；列表/创建/更新/删除权限分别为 `system:flag:list` / `system:flag:add` / `system:flag:edit` / `system:flag:remove`）。接口：`GET /sys-feature-flags`（分页 + `flagKey` 模糊搜索）、`POST /sys-feature-flags`、`PATCH /sys-feature-flags/:id`（`flagKey` 创建后不可修改）、`DELETE /sys-feature-flags/:id`；评估接口 `GET /sys-feature-flags/evaluate` 仅需登录，返回 `{ [flagKey]: boolean }`（未配置的 key 不在结果中，按 `false` 处理）。
- **后端使用**：注入 `SysFeatureFlagService`，调用 `await this.featureFlags.isEnabled("new-dashboard", currentUser)`；未配置或总开关关闭时返回 `false`，调用方继续走旧路径。
- **授权与默认**：seed 创建「功能开关」菜单与 3 个按钮权限并授予超级管理员角色（`roleId=1`）；其他角色由管理员在「角色管理 → 分配菜单」中授权。新建开关默认 `enabled=false, rolloutPercent=0`，不配置任何开关时所有 `isEnabled` 都返回 `false`。

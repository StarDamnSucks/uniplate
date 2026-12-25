# 已知限制

- 视觉回归依赖本地 Docker 与已启动的 PostgreSQL / Redis 测试服务；基线只能在固定容器中更新，流程见 [tests/visual/README.md](../../tests/visual/README.md)。
- 前端覆盖率仍在逐步提高，门禁阈值见 `scripts/check-coverage.mjs`。
- 默认管理员密码只用于本地开发，生产必须显式设置强密码。
- 跨标签页刷新锁在无 Web Locks 的非安全上下文（如内网 HTTP）降级为 localStorage 租约。租约没有原子 CAS，极端交错下两个标签页可能同时刷新，单会话策略会让其中一方被登出（重新登录又会踢掉另一方）。fence + 随机稳定窗口已把窗口压到毫秒级，影响仅限互踢/重新登录，不会产生脏数据。
- 创建类接口可选支持 `Idempotency-Key`（`POST /sys-users`、`/sys-roles`、`/sys-menus`、`/sys-depts`，仅请求携带 1-128 个可见 ASCII 的键时生效）：Redis 以「用户 + 方法 + 路径 + key」去重并保存首次成功响应 24h，相同 key 与相同请求体重放首次响应且只写库一次；相同 key 不同请求体或等待在途请求超时返回 409。前端创建表单按一次逻辑提交生成 key，失败重试（表单内容不变）与 401 刷新重放时复用同一 key。不带 key 时行为不变；其他 POST（登录、改密、批量操作等）不启用。Redis 不可用时降级为无幂等执行（由数据库唯一约束兜底，同名不同 path 的菜单仍可能重复创建）。

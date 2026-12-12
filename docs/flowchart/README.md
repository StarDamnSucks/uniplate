# Uniplate 管理系统 — 功能流程图

> 生成日期：2026-06-30
> 用途：测试用例设计参考、开发流程梳理

## 关联文档

| 文档 | 说明 |
|------|------|
| [功能模块总览](../architecture/modules-overview.md) | 数据库表结构、模块概览、设计模式 |
| [API 接口定义](../architecture/api-endpoints.md) | 所有 API 端点的请求/响应定义 |
| [功能流程文档](../architecture/business-flows.md) | 端到端业务流程（含 Mermaid 时序图） |

## 流程图目录

| 流程 | 文件 | 测试覆盖 |
|------|------|---------|
| [认证流程](./auth-flow.md) | 登录 → Token 刷新 → 登出 | ✅ 完整 |
| [用户管理](./user-management-flow.md) | 用户 CRUD + 角色分配 | ✅ 完整 |
| [角色权限](./role-permission-flow.md) | 角色 CRUD + 菜单分配 + 数据权限 | ✅ 完整 |
| [菜单管理](./menu-management-flow.md) | 菜单树 CRUD | ✅ 完整 |
| [部门管理](./dept-management-flow.md) | 部门树 CRUD + 子部门级联 | ✅ 完整 |
| [日志管理](./log-management-flow.md) | 操作日志 + 登录日志 | ✅ 完整 |
| [前端路由守卫](./frontend-guard-flow.md) | AuthGuard + 懒加载 + 错误边界 | ✅ 完整 |

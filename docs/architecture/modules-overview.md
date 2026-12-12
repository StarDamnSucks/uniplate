# 功能模块总览

> 基于 `packages/database/prisma/schema.prisma`、`packages/system-core/src/` 与 `apps/admin-api/src/` 生成
> 最后更新：2026-11-14

## 代码分层

| 位置                   | 职责                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `apps/admin-api`       | HTTP 层：`src/main.ts`、`src/app.module.ts`、`src/system/<domain>/`、`src/auth/`、`src/metrics/`、`src/health.controller.ts`；`src/controllers.module.ts` 集中注册 |
| `packages/database`    | 数据库契约包：Prisma schema / migrations / seed（含完整 `sys_*` 业务模型）                                      |
| `packages/server-core` | 基础设施层：PrismaService / Redis / 通用管道、过滤器、拦截器、工具                                               |
| `packages/system-core` | 业务层：Auth/RBAC + 5 个系统域；各域 `Sys*Module` 由 `SystemModule` 聚合导出                                     |

> `database` 持有含 `sys_*` 业务模型的完整 schema；Auth/RBAC 位于 `system-core` 并直接查询这些模型。依赖方向固定为 `admin-api → system-core → server-core`，`server-core` 不再依赖业务模块。

## 系统架构图

```mermaid
graph TB
    subgraph "HTTP 层（apps/admin-api）"
        CTRL[ControllersModule<br/>集中注册 auth + 5 个系统域控制器]
    end

    subgraph "业务层（packages/system-core）"
        USER[用户 user]
        ROLE[角色 role]
        MENU[菜单 menu]
        DEPT[部门 dept]
        LOG[日志 log]
    end

    subgraph "平台层（packages/server-core）"
        AUTH[认证 auth]
        PRISMA[PrismaService]
        REDIS[RedisService / CacheHelper]
        COMMON[Guards / Interceptors / Filters]
    end

    subgraph "Database (PostgreSQL 16)"
        DB[(sys_user / sys_role / sys_menu<br/>sys_dept / sys_operation_log / sys_login_info<br/>关联表)]
    end

    subgraph "Cache (Redis 7)"
        RC[(Token黑名单 / 权限缓存<br/>菜单树缓存 / 部门树缓存<br/>数据权限缓存)]
    end

    CTRL --> AUTH
    CTRL --> USER
    CTRL --> ROLE
    CTRL --> MENU
    CTRL --> DEPT
    CTRL --> LOG

    AUTH --> PRISMA
    AUTH --> REDIS
    USER --> PRISMA
    USER --> REDIS
    ROLE --> PRISMA
    ROLE --> REDIS
    MENU --> PRISMA
    MENU --> REDIS
    DEPT --> PRISMA
    DEPT --> REDIS
    LOG --> PRISMA

    PRISMA --> DB
    REDIS --> RC
    COMMON --> PRISMA
    COMMON --> REDIS
```

## 模块概览

| 模块     | 路由前缀       | 数据库表                                     | 权限标识前缀      | 说明                         |
| -------- | -------------- | -------------------------------------------- | ----------------- | ---------------------------- |
| 认证     | `/auth`        | `sys_user`, `sys_login_info`                 | —                 | 登录、登出、Token 刷新       |
| 用户管理 | `/sys-users`   | `sys_user`, `sys_user_role`                  | `system:user:*`   | 用户 CRUD、角色分配          |
| 角色管理 | `/sys-roles`   | `sys_role`, `sys_role_menu`, `sys_role_dept` | `system:role:*`   | 角色 CRUD、菜单/部门权限分配 |
| 菜单管理 | `/sys-menus`   | `sys_menu`, `sys_role_menu`                  | `system:menu:*`   | 菜单树 CRUD                  |
| 部门管理 | `/sys-depts`   | `sys_dept`, `sys_role_dept`                  | `system:dept:*`   | 部门树 CRUD                  |
| 日志管理 | `/sys-logs`    | `sys_operation_log`, `sys_login_info`        | `monitor:*`       | 操作日志、登录日志           |

> 服务实现：认证与 RBAC 在 `packages/system-core/src/auth/`、`packages/system-core/src/rbac/`，其余 5 个域在 `packages/system-core/src/<domain>/`；HTTP 控制器在 `apps/admin-api/src/system/<domain>/`，认证/指标/健康检查分别在 `src/auth/`、`src/metrics/`、`src/health.controller.ts`，统一由 `apps/admin-api/src/controllers.module.ts` 注册。

## 数据库表关系图

> 以下为核心业务字段节选，完整列定义以 `schema.prisma` 为准。

```mermaid
erDiagram
    SysUser {
        bigint userId PK
        bigint deptId FK "部门"
        string username UK "用户名"
        string nickname "昵称"
        string password "bcrypt 哈希"
        string email "邮箱"
        string phoneNumber "手机号"
        string avatar "头像"
        int status "0=停用 1=正常"
        boolean isAdmin "是否超级管理员"
        string loginIp "最后登录IP"
        datetime loginDate "最后登录时间"
        string refreshTokenHash "Refresh Token哈希"
        int authVersion "认证版本（改密/停用递增）"
        boolean mustChangePassword "首次登录/重置密码后强制改密"
        datetime deletedAt "软删除标记"
    }

    SysRole {
        bigint roleId PK
        string roleName "角色名称"
        string roleKey UK "角色标识"
        int roleSort "排序"
        int dataScope "数据权限：1-5"
        int status "0=停用 1=正常"
        boolean isSystem "系统内置角色"
        datetime deletedAt
    }

    SysMenu {
        bigint menuId PK
        string menuName "菜单名称"
        int menuType "0=目录 1=菜单 2=按钮"
        bigint parentId "父菜单ID"
        string permission "权限标识"
        string path "路由路径"
        int orderNum "显示排序"
        string routerName "路由名称"
        string metaInfo "元信息(JSON)"
        int status "0=停用 1=正常"
        datetime deletedAt
    }

    SysDept {
        bigint deptId PK
        bigint parentId "父部门ID"
        string ancestors "祖级列表"
        string deptName "部门名称"
        int orderNum "显示排序"
        string leaderName "负责人名称"
        string phone "联系电话"
        string email "邮箱"
        int status "0=停用 1=正常"
        datetime deletedAt
    }

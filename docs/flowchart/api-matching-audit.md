# 前后端接口匹配审查报告

> 审查日期：2026-06-30

## 审查结果

| 指标 | 数值 |
|------|------|
| 后端端点总数 | 39 |
| 前端调用总数 | 35 |
| 匹配成功 | 38/39 (97.4%) |
| 孤儿前端调用 | 0 |
| 未使用的后端端点 | 0 |
| **路径不匹配** | **1** |

## ❌ 发现的不匹配

### `batchDeletePosts` 路径错误（已修复）

| | 前端 | 后端 |
|--|------|------|
| 方法 | `DELETE` | `DELETE` |
| 路径 | `/sys-posts` | `/sys-posts/batch` |
| 状态 | **已修复** ✅ | — |

前端 `services/post.ts` 的 `batchDeletePosts()` 原先调用 `DELETE /sys-posts`，但后端期望 `DELETE /sys-posts/batch`。这会导致请求命中单条删除路由或返回 404。

## 各模块匹配详情

### ✅ Auth 模块 — 4/4 匹配

| 端点 | 前端调用 | 状态 |
|------|---------|------|
| `POST /auth/login` | `login()` | ✅ |
| `POST /auth/refresh` | `refreshToken()` | ✅ |
| `GET /auth/me` | `getCurrentUser()` | ✅ |
| `POST /auth/logout` | `logout()` | ✅ |

### ✅ User 模块 — 4/4 匹配

| 端点 | 前端调用 | 状态 |
|------|---------|------|
| `GET /sys-users` | `getUsers()` | ✅ |
| `POST /sys-users` | `createUser()` | ✅ |
| `PATCH /sys-users/:id` | `updateUser()` | ✅ |
| `DELETE /sys-users/:id` | `deleteUser()` | ✅ |

### ✅ Role 模块 — 6/7 匹配（1 端点复用）

| 端点 | 前端调用 | 状态 |
|------|---------|------|
| `GET /sys-roles` | `getRoles()`, `getAllRoles()` | ✅ |
| `POST /sys-roles` | `createRole()` | ✅ |
| `PATCH /sys-roles/:id` | `updateRole()` | ✅ |
| `DELETE /sys-roles/:id` | `deleteRole()` | ✅ |
| `GET /sys-roles/:id/menus` | `getRoleMenus()` | ✅ |
| `PUT /sys-roles/:id/menus` | `assignRoleMenus()` | ✅ |

### ✅ Menu 模块 — 4/4 匹配

| 端点 | 前端调用 | 状态 |
|------|---------|------|
| `GET /sys-menus/tree` | `getMenuTree()` | ✅ |
| `POST /sys-menus` | `createMenu()` | ✅ |
| `PATCH /sys-menus/:id` | `updateMenu()` | ✅ |
| `DELETE /sys-menus/:id` | `deleteMenu()` | ✅ |

### ✅ Dept 模块 — 4/4 匹配

| 端点 | 前端调用 | 状态 |
|------|---------|------|
| `GET /sys-depts` | `getDeptList()` | ✅ |
| `POST /sys-depts` | `createDept()` | ✅ |
| `PATCH /sys-depts/:id` | `updateDept()` | ✅ |
| `DELETE /sys-depts/:id` | `deleteDept()` | ✅ |

### ✅ Post 模块 — 6/6 匹配（修复后）

| 端点 | 前端调用 | 状态 |
|------|---------|------|
| `GET /sys-posts` | `getPosts()` | ✅ |
| `GET /sys-posts/options` | `getPostOptions()` | ✅ |
| `POST /sys-posts` | `createPost()` | ✅ |
| `PATCH /sys-posts/:id` | `updatePost()` | ✅ |
| `DELETE /sys-posts/:id` | `deletePost()` | ✅ |
| `DELETE /sys-posts/batch` | `batchDeletePosts()` | ✅ 已修复 |

### ✅ Config 模块 — 6/6 匹配

### ✅ Notice 模块 — 5/5 匹配

### ✅ Log 模块 — 6/6 匹配

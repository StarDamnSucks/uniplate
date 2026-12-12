# API 接口定义

> 基于 `apps/admin-api/src/system/*/`、`src/auth/`、`src/metrics/` 与 `src/health.controller.ts` 控制器代码生成
> Base URL: `http://localhost:8080`
> 响应格式: `{ code: 0, message: 'ok', data: T }`

---

## 目录

- [认证模块](#1-认证模块-auth)
- [用户管理](#2-用户管理-sys-users)
- [角色管理](#3-角色管理-sys-roles)
- [菜单管理](#4-菜单管理-sys-menus)
- [部门管理](#5-部门管理-sys-depts)
- [日志管理](#6-日志管理-sys-logs)
- [健康检查](#7-健康检查)
- [指标端点](#8-指标端点)

---

## 1. 认证模块 (`/auth`)

无需认证（`@Public()`），但接口受限流保护。

### 1.1 登录

```
POST /auth/login
Content-Type: application/json

Request:
{
  "username": "admin",     // 用户名
  "password": "admin123"   // 密码
}

Response:
{
  "accessToken": "eyJhbG...",       // JWT Access Token
  "csrfToken": "...",               // CSRF Token
  "mustChangePassword": false       // 是否需要立即修改密码
}

Set-Cookie:
  refresh_token=<httpOnly cookie>  // Refresh Token（7天有效期）
  csrf_token=<non-httpOnly cookie> // CSRF Token
```

- **限流**：5次/分钟
- **业务日志**：登录不写 `sys_operation_log`（未标注 `@BizLog`）；登录结果写入 `sys_login_info`
- **安全机制**：Timing Attack 防护（dummy hash + bcrypt.compare）+ 统一错误消息 "Invalid credentials"

### 1.2 刷新令牌

```
POST /auth/refresh
Cookie: refresh_token=<refreshToken>

Request: (空 body)

Response:
{
  "accessToken": "eyJhbG...",       // 新的 Access Token
  "csrfToken": "...",               // 新的 CSRF Token
  "mustChangePassword": false       // 是否需要立即修改密码
}
```

- **限流**：30次/分钟
- **安全机制**：Refresh Token（数据库 HMAC-SHA256 哈希 + `timingSafeEqual`）+ CSRF Token 双重校验

### 1.3 获取当前用户信息

```
GET /auth/me
Authorization: Bearer <accessToken>

Response:
{
  "id": 1,
  "username": "admin",
  "nickname": "管理员",
  "email": "admin@example.com",
  "avatar": "",
  "roles": ["admin"],
  "roleNames": ["超级管理员"],
  "permissions": ["*:*:*"]
}
```

- **跳过限流**（`@SkipThrottle()`）
- **冷启动优化**：权限缓存未命中时查询数据库并写入 Redis

### 1.4 登出

```
POST /auth/logout
Cookie: refresh_token=<refreshToken>; csrf_token=<csrfToken>
Authorization: Bearer <accessToken>   # 可选，AT 过期时仍可登出

Response: { "message": "ok" }
```

- **公开接口**：优先凭 Refresh Token 定位并撤销服务端会话；AT 已过期时也能登出
- **效果**：清除 Refresh Token 哈希、递增 `authVersion` 使全部旧 AT 失效、清除相关 Cookie
- **兜底**：Refresh Token 无效时至少把当前 AT 加入黑名单，并始终清除 Cookie
- **CSRF**：**不校验** CSRF double-submit。登出不需要伪造收益（攻击者最多让受害者掉线），
  且 `SameSite=Lax` 已阻止跨站写 Cookie 的 POST；若未来收紧，需要同时更新本文件与
  `auth.spec.ts` 的负向用例。

---

## 2. 用户管理 (`/sys-users`)

需认证 + `system:user:*` 权限。

### 2.1 获取用户列表

```
GET /sys-users?pageNum=1&pageSize=10&keyword=admin&status=1&email=

Query Parameters:
  pageNum   number  页码（默认 1，最大 10000；越界返回 400）
  pageSize  number  每页条数（默认 10，最大 100）
  keyword   string  用户名或昵称（模糊搜索）
  username  string  用户名（模糊搜索）
  status    number  状态（0=停用 1=正常）
  email     string  邮箱（模糊搜索）

Response:
{
  "rows": [
    {
      "userId": "1",
      "username": "admin",
      "nickname": "管理员",
      "email": "admin@example.com",
      "phoneNumber": "",
      "avatar": "",
      "status": 1,
      "loginIp": "127.0.0.1",
      "loginDate": "2026-01-01T00:00:00.000Z",
      "createTime": "2026-01-01T00:00:00.000Z",
      "updateTime": "2026-01-01T00:00:00.000Z"
    }
  ],
  "total": 1,
  "pageNum": 1,
  "pageSize": 10
}
```

- **数据权限过滤**：根据当前用户角色的 `dataScope` 自动过滤结果
- **权限标识**：`system:user:list`

### 2.2 创建用户

```
POST /sys-users
Content-Type: application/json
Authorization: Bearer <accessToken>

Request:
{
  "username": "zhangsan",       // 用户名（唯一）
  "nickname": "张三",           // 昵称
  "password": "password123",    // 密码（bcrypt 加密存储）
  "email": "zhangsan@example.com",
  "phoneNumber": "13800138000",
  "status": 1,                  // 0=停用 1=正常
  "deptId": "1",                // 所属部门 ID（字符串）
  "roleIds": ["1", "2"]        // 角色 ID 列表（字符串数组）
}
```

- **限流**：10次/分钟
- **业务日志**：`businessType=1`（新增）
- **权限标识**：`system:user:add`

### 2.3 更新用户

```
PATCH /sys-users/:id
Content-Type: application/json
Authorization: Bearer <accessToken>

Request:
{
  "nickname": "张三(已更新)",
  "email": "new@example.com",
  "status": 1,
  "deptId": null,              // 传 null 清空部门；不传表示不修改
  "email": null,               // 传 null 清空邮箱；不传表示不修改
  "phoneNumber": null,         // 传 null 清空手机号
  "roleIds": []                // 传 [] 清空全部角色
}
```

- **清空语义**：`email` / `phoneNumber` / `deptId` 传 `null` 可清空，`roleIds` 传 `[]` 可清空角色；字段缺省表示不修改。
- **密码**：本接口不再接受 `password`；重置密码请使用 `PATCH /sys-users/:id/password`。
- **限流**：30次/分钟
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:user:edit`

### 2.4 重置用户密码

```
PATCH /sys-users/:id/password
Content-Type: application/json
Authorization: Bearer <accessToken>

Request:
{
  "password": "NewStrong123"
}
```

- **影响**：清空 `refreshTokenHash`、递增 `authVersion`、置 `mustChangePassword=true`，目标用户立即下线并在下次登录强制改密。
- **安全机制**：不能重置自己的密码（自助改密走 `POST /auth/change-password`）；非超管不能重置超管或角色权限更高用户的密码。
- **限流**：10次/分钟
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:user:reset`

### 2.5 删除用户

```
DELETE /sys-users/:id
Authorization: Bearer <accessToken>

Response: { "message": "ok" }
```

- **软删除**：设置 `deletedAt` 时间戳
- **安全机制**：禁止自我删除（当前用户不能删除自己）
- **级联清理**：删除关联的 `sys_user_role` 记录
- **业务日志**：`businessType=3`（删除）
- **权限标识**：`system:user:remove`

### 2.6 批量启用/停用用户

```
PATCH /sys-users/batch/status
Content-Type: application/json

Request:
{
  "ids": [2, 3],
  "status": 0        // 0=停用 1=启用
}
```

- **停用**：同时清空 `refreshTokenHash`，强制已登录会话失效
- **安全机制**：不能停用当前登录用户
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:user:edit`
- **限流**：10次/分钟；单次最多 100 个用户

### 2.7 批量删除用户

```
DELETE /sys-users/batch
Content-Type: application/json

Request:
{
  "ids": [2, 3]
}
```

- **软删除**：批量设置 `deletedAt`，并清理 `sys_user_role` 关联
- **安全机制**：任一用户为当前登录用户或超级管理员时整批拒绝
- **业务日志**：`businessType=3`（删除）
- **权限标识**：`system:user:remove`
- **限流**：10次/分钟；单次最多 100 个用户

---

## 3. 角色管理 (`/sys-roles`)

需认证 + `system:role:*` 权限。

### 3.1 获取角色列表

```
GET /sys-roles?pageNum=1&pageSize=10&roleName=管理员&roleKey=admin&status=1

Query Parameters:
  pageNum   number  页码（最大 10000；越界返回 400）
  pageSize  number  每页条数（最大 100）
  roleName  string  角色名称（模糊搜索）
  roleKey   string  角色标识（模糊搜索）
  status    number  状态（0=停用 1=正常）
```

- **权限标识**：`system:role:list`

### 3.2 创建角色

```
POST /sys-roles
Content-Type: application/json

Request:
{
  "roleName": "测试角色",
  "roleKey": "test",
  "roleSort": 1,
  "dataScope": 1,   // 1=全部 2=自定义 3=本部门 4=本部门及以下 5=仅本人
  "status": 1
}
```

- **业务日志**：`businessType=1`（新增）
- **权限标识**：`system:role:add`

### 3.3 更新角色

```
PATCH /sys-roles/:id
Content-Type: application/json

Request:
{
  "roleName": "测试角色(已更新)",
  "roleSort": 2,
  "dataScope": 3,
  "status": 1
}
```

- **缓存失效**：如果 `dataScope` 或 `status` 变更，清除关联用户的权限缓存
- **数据授权拆分**：`dataScope` 变更除 `system:role:edit` 外还需
  `system:role:grant`；`deptIds` 不再接受于 `PATCH`，自定义部门统一走
  `PUT /sys-roles/:id/depts`
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:role:edit`

### 3.4 删除角色

```
DELETE /sys-roles/:id
Authorization: Bearer <accessToken>

Response: { "message": "ok" }
```

- **安全保护**：
  - 系统内置角色（如 admin）不允许删除
  - 有用户关联的角色不允许删除
- **业务日志**：`businessType=3`（删除）
- **权限标识**：`system:role:remove`

### 3.5 获取角色菜单

```
GET /sys-roles/:id/menus
Authorization: Bearer <accessToken>

Response:
{
  "menuIds": [1, 2, 3, 10, 20]  // 已关联菜单 ID 列表
}
```

- **权限标识**：`system:role:list`

### 3.6 分配角色菜单

```
PUT /sys-roles/:id/menus
Content-Type: application/json

Request:
{
  "menuIds": [1, 2, 3, 10, 100]  // 全量替换
}
```

- **全量替换**：先删除旧关联，再创建新关联（事务）
- **菜单校验**：验证所有 menuId 均有效
- **缓存清理**：清除关联用户权限缓存
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:role:grant`（与 `system:role:edit` 分离）

---

## 4. 菜单管理 (`/sys-menus`)

需认证 + `system:menu:*` 权限。

### 4.1 获取菜单树

```
GET /sys-menus/tree?menuType=0

Query Parameters:
  menuType  number  菜单类型（可选：0=目录 1=菜单 2=按钮）

Response:
[
  {
    "menuId": "1",
    "menuName": "系统管理",
    "menuType": 0,        // 目录
    "orderNum": 1,
    "path": "/system",
    "permission": "",
    "children": [
      {
        "menuId": "100",
        "menuName": "用户管理",
        "menuType": 1,    // 菜单
        "path": "/system/users",
        "permission": "system:user:list",
        "children": [
          {
            "menuId": "101",
            "menuName": "新增用户",
            "menuType": 2, // 按钮
            "permission": "system:user:add"
          }
        ]
      }
    ]
  }
]
```

- **三级结构**：目录 (0) → 菜单 (1) → 按钮 (2)
- **缓存**：`cache:menus:tree`（菜单变更后失效）
- **权限**：仅要求登录；非管理员按角色菜单过滤

### 4.2 获取全部菜单（管理用）

```
GET /sys-menus

Response: 同 4.1（嵌套菜单树）
```

- 不按 `status` / `menuType` 过滤，包含已停用菜单和按钮类型
- 用于菜单管理页与角色授权弹窗
- **缓存**：`cache:menus:all`（菜单变更后失效）
- **权限**：`system:menu:list` 或 `system:role:list`

### 4.3 创建菜单

```
POST /sys-menus
Content-Type: application/json

Request:
{
  "menuName": "用户管理",
  "menuType": 1,          // 0=目录 1=菜单 2=按钮
  "parentId": 0,           // 父菜单ID（0=顶级）
  "orderNum": 1,
  "path": "/system/users",
  "routerName": "Users",
  "permission": "system:user:list",
  "metaInfo": "{\"icon\":\"User\",\"keepAlive\":true}",
  "status": 1
}
```

- **权限标识限制**：仅超级管理员可设置 `permission`，避免持有 `system:menu:add`
  的角色新建任意权限码
- **业务日志**：`businessType=1`（新增）
- **权限标识**：`system:menu:add`

### 4.4 更新菜单

```
PATCH /sys-menus/:id
Content-Type: application/json

Request:
{
  "menuName": "用户管理(已更新)",
  "orderNum": 2,
  "status": 1
}
```

- **字段限制**：`permission`、`status`、`menuType`、`path` 变更仅允许超级管理员，
  防止 `system:menu:edit` 改写自己角色已挂载菜单的权限标识后提权
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:menu:edit`

### 4.5 删除菜单

```
DELETE /sys-menus/:id
Authorization: Bearer <accessToken>

Response: { "message": "ok" }
```

- **注意**：仅逻辑删除（设置 `deletedAt`），删除前检查是否有子菜单或关联角色
- **业务日志**：`businessType=3`（删除）
- **权限标识**：`system:menu:remove`

---

## 5. 部门管理 (`/sys-depts`)

需认证 + `system:dept:*` 权限。

### 5.1 获取部门列表

```
GET /sys-depts
Authorization: Bearer <accessToken>

Response:
[
  {
    "deptId": "1",
    "parentId": 0,
    "deptName": "总公司",
    "orderNum": 1,
    "leaderName": "管理员",
    "phone": "13800138000",
    "email": "admin@example.com",
    "status": 1,
    "children": [
      {
        "deptId": "100",
        "parentId": 1,
        "deptName": "技术部",
        "orderNum": 1,
        "status": 1,
        "children": []
      }
    ]
  }
]
```

- **树形结构**：返回嵌套的树形数据
- **数据范围**：非超管仅返回自身数据权限范围内的部门及其祖先
- **缓存**：`cache:depts:tree`（带版本号，部门变更后失效）
- **权限标识**：`system:dept:list`

### 5.2 创建部门

```
POST /sys-depts
Content-Type: application/json

Request:
{
  "parentId": "0",             // 父部门ID（字符串）
  "deptName": "测试部门",
  "orderNum": 1,
  "leader": "管理员",           // 负责人名称
  "phone": "13800138000",
  "email": "dept@example.com",
  "status": 1
}
```

- **ancestors 自动维护**：根据 `parentId` 自动计算祖级列表
- **数据范围**：非超管只能在自身可见范围内创建子部门，不能新建顶级部门
- **业务日志**：`businessType=1`（新增）
- **权限标识**：`system:dept:add`

### 5.3 更新部门

```
PATCH /sys-depts/:id
Content-Type: application/json

Request:
{
  "deptName": "测试部门(已更新)",
  "orderNum": 2,
  "parentId": "100",           // 父部门ID变更时自动重新计算 ancestors（可选）
  "leader": "新负责人",         // 负责人名称（可选）
  "status": 1
}
```

- **数据范围**：非超管只能更新自身可见范围内的部门，且不能把部门移出该范围
- **业务日志**：`businessType=2`（修改）
- **权限标识**：`system:dept:edit`
- **ancestors 自动维护**：当 `parentId` 变更时自动重新计算祖级列表并递归更新所有子部门

### 5.4 删除部门

```
DELETE /sys-depts/:id
Authorization: Bearer <accessToken>

Response: { "message": "ok" }
```

- **级联保护**：有子部门或关联用户的部门不允许删除
- **数据范围**：非超管只能删除自身可见范围内的部门
- **业务日志**：`businessType=3`（删除）
- **权限标识**：`system:dept:remove`
- **缓存清理**：递增部门/数据范围版本号并清除 `cache:depts:*` 与 `cache:datascope:*`

---

## 6. 日志管理 (`/sys-logs`)

需认证 + `monitor:*` 权限。

### 6.1 获取操作日志列表

```
GET /sys-logs/operations?pageNum=1&pageSize=10&username=admin&status=1&businessType=1&startTime=2026-01-01&endTime=2026-12-31

Query Parameters:
  pageNum       number  页码（最大 10000；越界返回 400）
  pageSize      number  每页条数（最大 100）
  username      string  用户名（模糊搜索）
  status        number  操作状态（0=失败 1=成功）
  businessType  number  业务类型（1=新增 2=修改 3=删除 4=导出 10=登录）
  startTime     string  开始时间（ISO 日期字符串）
  endTime       string  结束时间（ISO 日期字符串）
```

- **物理表**：`sys_operation_log`
- **权限标识**：`monitor:operlog:list`

### 6.2 获取操作日志详情

```
GET /sys-logs/operations/:id
Authorization: Bearer <accessToken>
```

- **返回**：请求参数（`operationParam`）、响应结果（`operationResult`）、错误堆栈（`errorStack`）
- **物理表**：`sys_operation_log`
- **权限标识**：`monitor:operlog:list`

### 6.3 删除操作日志

```
DELETE /sys-logs/operations/:id
Authorization: Bearer <accessToken>
```

- **物理删除**：日志使用物理删除（非软删除）
- **权限标识**：`monitor:operlog:remove`

### 6.4 批量清理操作日志

```
DELETE /sys-logs/operations/batch?beforeDate=2026-06-01T00:00:00.000Z
Authorization: Bearer <accessToken>
```

- **限流**：5次/分钟
- **物理删除**：删除指定时间之前的所有操作日志
- **时间格式**：`beforeDate` 必须是带时区的完整 ISO 时间；date-only 会被拒绝，
  且截止时间不得晚于当前时间前 7 天（最小保留期）

### 6.5 获取登录日志列表

```
GET /sys-logs/logins?pageNum=1&pageSize=10&username=admin&status=1&startTime=2026-01-01&endTime=2026-12-31

Query Parameters:
  pageNum     number  页码（最大 10000；越界返回 400）
  pageSize    number  每页条数（最大 100）
  username    string  用户名（模糊搜索）
  status      number  登录状态（0=失败 1=成功）
  startTime   string  开始时间（ISO 日期字符串）
  endTime     string  结束时间（ISO 日期字符串）
```

- **限流**：30次/分钟
- **物理表**：`sys_login_info`
- **权限标识**：`monitor:logininfor:list`

### 6.6 删除登录日志

```
DELETE /sys-logs/logins/:id
Authorization: Bearer <accessToken>
```

- **物理删除**
- **权限标识**：`monitor:logininfor:remove`

### 6.7 批量清理登录日志

```
DELETE /sys-logs/logins/batch?beforeDate=2026-06-01T00:00:00.000Z
Authorization: Bearer <accessToken>
```

- **限流**：5次/分钟
- **物理删除**：删除指定时间之前的所有登录日志
- **时间格式**：`beforeDate` 必须是带时区的完整 ISO 时间；date-only 会被拒绝，
  且截止时间不得晚于当前时间前 7 天（最小保留期）

---

## 7. 健康检查

```
GET /health
```

无需认证（`@Public()`），返回服务运行状态。

## 8. 指标端点

```
GET /metrics
```

`METRICS_ENABLED=true` 时启用；生产环境启用时必须配置 `METRICS_TOKEN`，请求需带
`Authorization: Bearer <METRICS_TOKEN>`。该控制器使用 `@ApiExcludeController`，
因此按设计不出现在 Swagger / `api-swagger.json` 中，漂移检查无需额外处理；只有人工核对「实际路由 vs OpenAPI」时才需要把 `/metrics` 计入预期差异。

---

## 附录：全局配置

### 请求头

| 头                              | 说明             | 必需                                                  |
| ------------------------------- | ---------------- | ----------------------------------------------------- |
| `Authorization: Bearer <token>` | JWT Access Token | 除 `/auth/login`、`/auth/refresh`、`/health`、`/metrics` 外均需要 |
| `Authorization: Bearer <METRICS_TOKEN>` | 指标访问令牌 | 仅 `/metrics`（生产启用且配置 token 时；非生产未配置可匿名） |
| `x-csrf-token`                  | CSRF Token       | 仅 `/auth/refresh` 需要                               |

### 响应格式

```json
{
  "code": 0, // 状态码（0=成功）
  "message": "ok", // 提示消息
  "data": {} // 业务数据
}
```

### 错误码

| HTTP 状态码 | code | 说明                     |
| ----------- | ---- | ------------------------ |
| 200         | 0    | 成功                     |
| 400         | 400  | 请求参数错误             |
| 401         | 401  | 未认证或 Token 过期      |
| 403         | 403  | 权限不足                 |
| 404         | 404  | 资源不存在               |
| 409         | 409  | 数据冲突（如用户名重复） |
| 429         | 429  | 请求过于频繁（限流）     |
| 500         | 500  | 服务器内部错误           |

---

## 补充接口（2026-11-08 补齐）

以下接口在代码与 Swagger 中存在，此前文档遗漏：

### POST /auth/change-password

修改当前用户密码。需登录，无需额外权限；请求体 `{ oldPassword, newPassword }`。
改密成功后清空 `refresh_token_hash`、递增 `authVersion`，当前 Access Token 立即失效。

### GET /sys-depts/options

表单选项用的轻量部门树，仅返回 `deptId/deptName/parentId`。
权限：`system:dept:list`、`system:user:add`、`system:user:edit`、`system:role:add`、`system:role:edit` 任一。
非超管按数据范围过滤（仅返回可见部门及其祖先）。

### GET /sys-roles/options

表单选项用的启用角色列表，仅返回 `roleId/roleName/roleKey`。
权限：`system:user:add`、`system:user:edit`、`system:role:add`、`system:role:edit` 任一。

### PUT /sys-roles/:id/depts

全量替换角色的自定义数据权限部门（仅 `dataScope=2` 可分配非空部门）。
权限：`system:role:grant`。变更后清除该角色关联用户的权限/数据范围缓存。

### POST /auth/unlock

管理员解除指定用户名的登录锁定（清理账号维度与所有「用户名 + IP」失败计数）。
权限：`system:user:edit`；请求体 `{ username }`，返回 `{ success, cleared }`。
用于账号维度锁定（默认 100 次/60 分钟）触发后的运维恢复。

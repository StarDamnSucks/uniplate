# 功能流程文档

> 涵盖核心业务功能的端到端流程，基于数据库设计和 API 路由定义
> 最后更新：2026-11-05

---

## 目录

1. [认证流程（登录 → Token 刷新 → 登出）](#1-认证流程)
2. [用户管理流程（CRUD + 角色分配）](#2-用户管理流程)
3. [角色权限管理流程（CRUD + 菜单分配 + 数据权限）](#3-角色权限管理流程)
4. [菜单管理流程（菜单树 CRUD）](#4-菜单管理流程)
5. [部门管理流程（部门树 CRUD）](#5-部门管理流程)
6. [日志管理流程（操作日志 + 登录日志）](#6-日志管理流程)
7. [全局中间件流程](#7-全局中间件流程)

---

## 1. 认证流程

### 1.1 登录流程

```mermaid
sequenceDiagram
    participant Client as 前端
    participant AuthC as AuthController
    participant AuthS as AuthService
    participant Prisma as PrismaService
    participant Redis as RedisService

    Client->>AuthC: POST /auth/login {username, password}
    AuthC->>AuthS: login(username, password, ip)
    AuthS->>AuthS: 检查登录失败次数（Redis/Memory）
    AuthS->>Prisma: findUnique(syUser, where username)
    alt 用户不存在
        AuthS->>AuthS: bcrypt.compare(dummyHash) ← Timing Attack 防护
        AuthS->>Redis: incr 失败计数
        AuthS->>AuthS: recordLoginLog(status=0)
        AuthS-->>Client: throw UnauthorizedException("Invalid credentials")
    else 用户存在
        AuthS->>AuthS: bcrypt.compare(password, user.password)
        alt 密码错误
            AuthS->>Redis: incr 失败计数
            AuthS->>AuthS: recordLoginLog(status=0)
            AuthS-->>Client: throw UnauthorizedException("Invalid credentials")
        else 密码正确
            AuthS->>AuthS: 检查 status=1
            alt 账号停用
                AuthS->>AuthS: recordLoginLog(status=0)
                AuthS-->>Client: throw UnauthorizedException("Invalid credentials")
            else 账号正常
                AuthS->>Redis: del 失败计数
                AuthS->>Prisma: 查询用户角色和权限
                AuthS->>AuthS: 生成 Access Token (15min, HS256/issuer/audience)
                AuthS->>AuthS: 生成 Refresh Token (7d, 含 sessionStart 绝对会话起点)
                AuthS->>AuthS: await 记录登录日志（sys_login_info）
                AuthS-->>AuthC: 返回 {accessToken, refreshToken, csrfToken, mustChangePassword}
                AuthC->>AuthC: setAuthCookies(refreshToken, csrfToken)
                AuthC-->>Client: { accessToken, csrfToken, mustChangePassword }
            end
        end
    end
```

### 1.2 Token 刷新流程

```mermaid
sequenceDiagram
    participant Client as 前端
    participant AuthC as AuthController
    participant AuthS as AuthService
    participant Prisma as PrismaService

    Client->>AuthC: POST /auth/refresh (Cookie: refresh_token, Header: x-csrf-token)
    AuthC->>AuthS: refresh(req)
    AuthS->>AuthS: 从 Cookie 提取 refreshToken
    AuthS->>AuthS: 从 Header 提取 csrfToken
    AuthS->>AuthS: 校验 CSRF Token 匹配
    alt CSRF 不匹配
        AuthS-->>Client: throw UnauthorizedException("CSRF 校验失败")
    else CSRF 匹配
        AuthS->>AuthS: 验证 JWT Refresh Token (tokenType=refresh + 固定算法/issuer/audience)
        AuthS->>AuthS: 校验 sessionStart 未超过绝对会话上限 (7d)
        AuthS->>Prisma: 查询用户的 refreshTokenHash
        AuthS->>AuthS: timingSafeEqual(HMAC-SHA256(refreshToken), hash)
        alt 哈希不匹配
            AuthS-->>Client: throw UnauthorizedException("Refresh Token 无效")
        else 哈希匹配
            AuthS->>AuthS: 签发新的 Access Token
            AuthS->>AuthS: 签发新的 Refresh Token（沿用 sessionStart）+ 更新数据库哈希
            AuthS-->>AuthC: 返回 {accessToken, refreshToken, csrfToken}
            AuthC->>AuthC: setAuthCookies(refreshToken, csrfToken)
            AuthC-->>Client: { accessToken }
        end
    end
```

### 1.3 登出流程

```mermaid
sequenceDiagram
    participant Client as 前端
    participant AuthC as AuthController
    participant AuthS as AuthService
    participant Redis as RedisService

    Client->>AuthC: POST /auth/logout (Cookie: refresh_token, 可选 Authorization)
    AuthC->>AuthS: logoutByRefreshToken(refreshToken, accessToken)
    AuthS->>AuthS: 验证 Refresh Token 并解析 userId（AT 过期也可登出）
    AuthS->>AuthS: 清除数据库 Refresh Token 哈希 + 递增 authVersion
    AuthS->>Redis: 将 Access Token 加入黑名单 (auth:blacklist:{token})
    AuthS->>Redis: 清除 Rotation/CSRF 状态与用户状态缓存
    AuthS-->>AuthC: { message: "ok" }
    AuthC->>AuthC: 始终 clearAuthCookies()
    AuthC-->>Client: { message: "ok" }
```

---

## 2. 用户管理流程

### 2.1 用户 CRUD 流程

```mermaid
flowchart TD
    %% 导航
    ENTER[进入用户管理页] --> LIST[GET /sys-users]
    LIST --> RENDER[渲染用户表格]

    %% 创建
    RENDER --> CREATE[点击新建]
    CREATE --> FORM[填写表单<br/>username, nickname, password<br/>email, deptId, roleIds]
    FORM --> SUBMIT[POST /sys-users]
    SUBMIT --> HASH[bcrypt.hash(password)]
    HASH --> CHECK_USER{用户名是否重复}
    CHECK_USER -->|P2002 唯一约束冲突| ERR_USER[返回 409 用户名已存在]
    CHECK_USER -->|通过| PRISMA_C[Prisma.sysUser.create]
    PRISMA_C --> LINK[创建 sysUserRole 关联]
    LINK --> DONE[刷新列表 + 成功提示]

    %% 编辑
    RENDER --> EDIT[点击编辑]
    EDIT --> EFORM[修改字段]
    EFORM --> ESUBMIT[PATCH /sys-users/:id]
    ESUBMIT --> CHECK_UNIQUE{唯一约束冲突?}
    CHECK_UNIQUE -->|P2002 用户名重复| ERR_USERNAME[返回 409 用户名已存在]
    CHECK_UNIQUE -->|通过| PRISMA_U[Prisma.sysUser.update]
    PRISMA_U --> U_ROLES[更新角色关联：先删后建]
    U_ROLES --> UCACHE[清除用户权限缓存]
    UCACHE --> DONE

    %% 删除
    RENDER --> DEL[点击删除]
    DEL --> CONFIRM[确认弹窗]
    CONFIRM -->|确认| DEL_API[DELETE /sys-users/:id]
    DEL_API --> CHECK_SELF{是否删除自己}
    CHECK_SELF -->|是| ERR_SELF[不允许自我删除]
    CHECK_SELF -->|否| PRISMA_D[事务：删除角色关联 + 软删除用户]
    PRISMA_D --> DCACHE[清除用户权限缓存]
    DCACHE --> DONE

    %% 搜索和筛选
    RENDER --> SEARCH[搜索/筛选/翻页]
    SEARCH --> REFETCH[重新请求列表]
    REFETCH --> RENDER
```

### 2.2 数据权限过滤流程

```mermaid
flowchart TD
    START[用户发起查询请求] --> GET_USER[获取当前用户信息]
    GET_USER --> GET_ROLES[查询用户角色列表]
    GET_ROLES --> SCOPE{遍历角色<br/>取最小 dataScope}

    SCOPE -->|1: 全部| ALL[无部门过滤]
    SCOPE -->|2: 自定义| CUSTOM[查询 sys_role_dept<br/>获取可见部门列表]
    SCOPE -->|3: 本部门| DEPT[deptId = 当前用户部门]
    SCOPE -->|4: 本部门及以下| SUB[deptId = 当前部门 + 子部门]
    %% TODO: 子部门递归查询尚未实现
    SCOPE -->|5: 仅本人| SELF[creatorId = 当前用户ID]

    ALL --> BUILD[构建 Prisma where 条件]
    CUSTOM --> BUILD
    DEPT --> BUILD
    SUB --> BUILD
    SELF --> BUILD

    BUILD --> EXEC[执行查询]
    EXEC --> RESULT[返回过滤后结果]
```

---

## 3. 角色权限管理流程

### 3.1 角色 CRUD

```mermaid
flowchart TD
    LIST[角色列表 GET /sys-roles] --> RENDER[渲染表格]

    RENDER --> NEW[新建角色]
    NEW --> INPUT[填写 roleName, roleKey<br/>roleSort, dataScope, status]
    INPUT --> NEW_API[POST /sys-roles]
    NEW_API --> CHECK_KEY{roleKey 重复?}
    CHECK_KEY -->|P2002| ERR_KEY[返回 409]
    CHECK_KEY -->|通过| INSERT[Prisma.sysRole.create]
    INSERT --> REFRESH[刷新列表]

    RENDER --> EDIT[编辑角色]
    EDIT --> UINPUT[修改字段]
    UINPUT --> UAPI[PATCH /sys-roles/:id]
    UAPI --> UPD[Prisma.sysRole.update]
    UPD --> CHANGED{dataScope 或 status 变更?}
    CHANGED -->|是| CLEAR[清除关联用户的<br/>perm:user 缓存]
    CHANGED -->|否| DONE
    CLEAR --> DONE[返回更新结果]

    RENDER --> DEL[删除角色]
    DEL --> CHECK_SYS{系统内置?<br/>roleKey=admin}
    CHECK_SYS -->|是| ERR_SYS[不允许删除系统角色]
    CHECK_SYS -->|否| CHECK_BIND{有用户关联?}
    CHECK_BIND -->|有| ERR_BIND[返回 409<br/>有 N 个用户]
    CHECK_BIND -->|无| TX_DEL[事务：删除角色菜单关联<br/>+ 逻辑删除角色]
    TX_DEL --> CLEAR2[清除相关权限缓存]
    CLEAR2 --> DONE
```

### 3.2 菜单分配流程

```mermaid
sequenceDiagram
    participant Client as 前端
    participant RoleC as RoleController
    participant RoleS as RoleService
    participant Prisma as PrismaService
    participant Redis as RedisService

    Note over Client,Redis: 获取已分配菜单
    Client->>RoleC: GET /sys-roles/:id/menus
    RoleC->>RoleS: getRoleMenus(id)
    RoleS->>Prisma: sysRoleMenu.findMany({ where roleId })
    Prisma-->>RoleS: [{menuId: 1}, {menuId: 2}]
    RoleS-->>Client: { menuIds: [1, 2] }

    Note over Client,Redis: 分配菜单
    Client->>RoleC: PUT /sys-roles/:id/menus { menuIds: [1,3,5] }
    RoleC->>RoleS: assignMenus(id, menuIds)
    RoleS->>Prisma: 校验所有 menuId 有效
    alt 存在无效 menuId
        RoleS-->>Client: throw BadRequestException
    else 全部有效
        RoleS->>Prisma: 事务开始
        Prisma->>Prisma: sysRoleMenu.deleteMany({ roleId })
        Prisma->>Prisma: sysRoleMenu.createMany({ menuId[] })
        RoleS->>Prisma: 查询该角色的所有用户
        RoleS->>Redis: 清除每个用户的 perm:user 缓存
        RoleS-->>Client: { success: true }
    end
```

---

## 4. 菜单管理流程

```mermaid
flowchart TD
    %% 查询菜单树
    ENTER[进入菜单管理] --> TREE[GET /sys-menus/tree]
    TREE --> CACHE{Redis 缓存命中?}
    CACHE -->|命中 cache:menus:tree| RETURN[返回缓存树]
    CACHE -->|未命中| DB[Prisma.sysMenu.findMany]
    DB --> BUILD[构建嵌套树结构]
    BUILD --> WRITE[写入 Redis 缓存]
    WRITE --> RETURN
    RETURN --> RENDER[渲染菜单树]

    %% 创建菜单
    RENDER --> ADD[添加菜单]
    ADD --> INPUT[填写 menuName, menuType<br/>parentId, path, permission]
    INPUT --> NEW[POST /sys-menus]
    NEW --> SAVE[Prisma.sysMenu.create]
    SAVE --> CLEAR[清除 cache:menus:tree]
    CLEAR --> REFRESH[刷新树]

    %% 更新菜单
    RENDER --> EDIT[编辑菜单]
    EDIT --> UINPUT[修改字段]
    UINPUT --> UPD[PATCH /sys-menus/:id]
    UPD --> PRISMA[Prisma.sysMenu.update]
    PRISMA --> UCLEAR[清除 cache:menus:tree]
    UCLEAR --> REFRESH

    %% 删除菜单
    RENDER --> DEL[删除菜单]
    DEL --> CONFIRM[确认弹窗]
    CONFIRM --> DEL_API[DELETE /sys-menus/:id]
    DEL_API --> SOFT[软删除: update deletedAt]
    SOFT --> DCLEAR[清除 cache:menus:tree]
    DCLEAR --> REFRESH
```

### 菜单类型与权限结构

```mermaid
graph TB
    subgraph "目录 (menuType=0)"
        DIR_SYSTEM["系统管理<br/>path: /system"]
    end

    subgraph "菜单 (menuType=1)"
        MENU_USER["用户管理<br/>path: /system/users<br/>perm: system:user:list"]
        MENU_ROLE["角色管理<br/>path: /system/roles<br/>perm: system:role:list"]
        MENU_MENU["菜单管理<br/>path: /system/menus<br/>perm: system:menu:list"]
    end

    subgraph "按钮 (menuType=2)"
        BTN_ADD["新增<br/>perm: system:user:add"]
        BTN_EDIT["编辑<br/>perm: system:user:edit"]
        BTN_DEL["删除<br/>perm: system:user:remove"]
    end

    DIR_SYSTEM --> MENU_USER
    DIR_SYSTEM --> MENU_ROLE
    DIR_SYSTEM --> MENU_MENU
    MENU_USER --> BTN_ADD
    MENU_USER --> BTN_EDIT
    MENU_USER --> BTN_DEL
```

---

## 5. 部门管理流程

```mermaid
flowchart TD
    %% 查询部门树
    ENTER[进入部门管理] --> LIST[GET /sys-depts]
    LIST --> CACHE{Redis 缓存命中?}
    CACHE -->|命中 cache:depts:tree| RETURN[返回缓存树]
    CACHE -->|未命中| DB[Prisma.sysDept.findMany<br/>where deletedAt=null]
    DB --> BUILD[构建嵌套树<br/>根据 parentId 分层]
    BUILD --> WRITE[写入 Redis 缓存]
    WRITE --> RETURN
    RETURN --> RENDER[渲染部门树]

    %% 创建部门
    RENDER --> ADD[添加部门]
    ADD --> INPUT[填写 deptName, parentId<br/>orderNum, leader, status]
    INPUT --> NEW[POST /sys-depts]
    NEW --> CALC[自动计算 ancestors<br/>按 parentId 查找祖级]
    CALC --> NAME_CHECK{同父下名称重复?}
    NAME_CHECK -->|重复| ERR_NAME[返回 409]
    NAME_CHECK -->|通过| SAVE[Prisma.sysDept.create]
    SAVE --> CLEAR[清除 cache:depts:tree]
    CLEAR --> REFRESH[刷新树]

    %% 更新部门
    RENDER --> EDIT[编辑部门]
    EDIT --> UINPUT[修改字段]
    UINPUT --> UPD[PATCH /sys-depts/:id]
    UPD --> PRISMA[Prisma.sysDept.update]
    PRISMA --> UCLEAR[清除 cache:depts:tree]
    UCLEAR --> REFRESH

    %% 删除部门
    RENDER --> DEL[删除部门]
    DEL --> CHECK_SUB{有子部门?}
    CHECK_SUB -->|有| ERR_SUB[不允许删除<br/>(有子部门)]
    CHECK_SUB -->|无| CHECK_USER{有用户关联?}
    CHECK_USER -->|有| ERR_USER[不允许删除<br/>(有 N 个用户)]
    CHECK_USER -->|无| SOFT[软删除]
    SOFT --> DCLEAR[清除 cache:depts:tree]
    DCLEAR --> REFRESH
```

---

## 6. 日志管理流程

### 6.1 操作日志

```mermaid
flowchart LR
    subgraph 写入流程
        REQ[用户请求] --> AOP[@BizLog 装饰器]
        AOP --> OLI[OperationLogInterceptor]
        OLI --> CAPTURE[捕获请求参数<br/>方法、URL、IP]
        CAPTURE --> EXEC[执行业务方法]
        EXEC --> RESPONSE[捕获响应结果]
        RESPONSE --> SAVE[OperationLogWriter.write<br/>→ Prisma.sysOperationLog.create<br/>记录状态、耗时]
    end

    subgraph 查询和清理
        QUERY[GET /sys-logs/operations] --> QDB[分页查询]
        DEL_OP[DELETE /sys-logs/operations/:id] --> PHYSICAL[物理删除]
        BATCH_DEL[DELETE /sys-logs/operations/batch<br/>?beforeDate=] --> BPHYSICAL[批量物理删除]
    end
```

### 6.2 登录日志

```mermaid
flowchart LR
    subgraph 写入流程
        LOGIN[POST /auth/login] --> AUTH[AUTH 服务处理登录]
        AUTH --> RESULT[登录成功/失败]
        RESULT --> WRITE[Prisma.sysLoginInfo.create<br/>记录用户名、IP、浏览器、状态]
    end

    subgraph 查询和清理
        QUERY_L[GET /sys-logs/logins] --> LQDB[分页查询]
        DEL_L[DELETE /sys-logs/logins/:id] --> LPHYSICAL[物理删除]
        BATCH_L[DELETE /sys-logs/logins/batch<br/>?beforeDate=] --> LBPHYSICAL[批量物理删除]
    end
```

### 6.3 @BizLog 装饰器模型

```mermaid
flowchart TD
    METH[控制器方法] --> DECO[@BizLog({ businessType, module })]
    DECO --> META[将元数据写入 Reflect Metadata]
    META --> OLI[OperationLogInterceptor.execute]
    OLI --> BEFORE[before: 记录请求参数]
    BEFORE --> NEXT[调用 next.handle()]
    NEXT --> AFTER[after: 捕获响应]
    AFTER --> BUILD_ENTRY[构建日志条目]
    BUILD_ENTRY --> DETAIL[请求模块 / URL / 方法<br/>请求参数 / 响应结果<br/>操作人 / 操作IP / 操作时间]
    DETAIL --> STATUS{状态}
    STATUS -->|成功| SUCCESS[status=1]
    STATUS -->|异常| ERROR[status=0<br/>记录 errorStack]
    SUCCESS --> SAVE[写入 sys_operation_log]
    ERROR --> SAVE
```

---

## 7. 全局中间件流程

### 7.1 请求处理管道

```mermaid
flowchart LR
    subgraph "请求进入"
        REQ_IN[HTTP Request] --> COMP[compression<br/>gzip 解压]
        COMP --> HELMET[helmet<br/>安全头]
        HELMET --> CORS[CORS<br/>跨域处理]
        CORS --> COOKIE[cookie-parser<br/>解析 Cookie]
    end

    subgraph "NestJS 管道"
        COOKIE --> VALID[ValidationPipe<br/>DTO 校验 + 转换]
        VALID --> SWAGGER[Swagger<br/>文档路由]
    end

    subgraph "拦截器"
        SWAGGER --> RCI[RequestContextInterceptor<br/>AsyncLocalStorage]
        RCI --> RTI[ResponseTransformInterceptor<br/>统一响应格式 + BigInt]
        RTI --> OLI[OperationLogInterceptor<br/>操作日志记录]
    end

    subgraph "守卫"
        OLI --> TG[DevSkipThrottlerGuard<br/>全局限流]
        TG --> JG[JwtAuthGuard<br/>JWT 认证]
        JG --> PG[PermissionsGuard<br/>权限校验]
    end

    subgraph "业务处理"
        PG --> CTRL[Controller]
        CTRL --> SVC[Service]
        SVC --> DB[(Database)]
    end

    subgraph "响应返回"
        DB --> RESP_PIPE[ResponseTransformInterceptor]
        RESP_PIPE --> RESP_OUT[HTTP Response]
    end
```

### 7.2 异常处理流程

```mermaid
flowchart TD
    REQ[HTTP 请求] --> GUARD((守卫层))
    GUARD -->|JWT 过期| JWT_ERR[UnauthorizedException]
    GUARD -->|权限不足| PERM_ERR[ForbiddenException]

    REQ --> VALID((ValidationPipe))
    VALID -->|DTO 校验失败| VALID_ERR[BadRequestException]

    REQ --> BIZ((业务层))
    BIZ -->|唯一约束冲突| P2002[ConflictException 用户名重复]
    BIZ -->|资源不存在| NF[NotFoundException]
    BIZ -->|限流触发| THROTTLE[ThrottlerException]

    JWT_ERR --> AEF[AllExceptionsFilter]
    PERM_ERR --> AEF
    VALID_ERR --> AEF
    P2002 --> AEF
    NF --> AEF
    THROTTLE --> AEF

    AEF --> FORMAT[统一错误格式<br/>{ code, message, data? }]
    FORMAT --> RESP[返回客户端]
```

---

## 附录：数据库迁移与种子数据

```mermaid
flowchart LR
    subgraph "开发流程"
        DEV[pnpm dev:api<br/>启动服务] --> MIG[pnpm -F @uniplate/database migrate<br/>应用迁移]
        MIG --> SEED[pnpm -F @uniplate/database seed<br/>填充初始数据]
        SEED --> START[服务就绪<br/>:8080]
    end

    subgraph "数据库变更"
        CHANGE[修改 packages/database/prisma/schema.prisma] --> GEN[生成迁移文件<br/>prisma migrate dev --name]
        GEN --> APPLY[应用到数据库]
        APPLY --> REGEN[重新生成 Prisma Client]
    end

    subgraph "数据查看"
        STUDIO[pnpm -F @uniplate/database studio] --> UI[Prisma Studio<br/>可视化数据编辑]
    end
```

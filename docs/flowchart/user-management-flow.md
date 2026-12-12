# 用户管理流程

## 用户 CRUD + 角色分配

```mermaid
flowchart TD
    %% 查询流程
    ENTER[进入用户管理页] --> USE_HOOK[usePaginatedList<br/>fetcher: getUsers]
    USE_HOOK --> API_LIST[GET /sys-users<br/>?pageNum&pageSize&username&status]
    API_LIST --> SERVICE_LIST[SysUserService.list]
    SERVICE_LIST --> DATA_SCOPE{数据权限过滤<br/>buildDataScopeFilter}
    DATA_SCOPE -->|scope 1| ALL[无过滤]
    DATA_SCOPE -->|scope 3| DEPT[deptId = 当前部门]
    DATA_SCOPE -->|scope 5| SELF[creatorId = 当前用户]
    DATA_SCOPE -->|scope 4| SUB_DEPT[deptId in 子部门列表]
    ALL & DEPT & SELF & SUB_DEPT --> QUERY[Prisma.findMany + count]
    QUERY --> RETURN_LIST[返回 {rows, total, pageNum, pageSize}]
    RETURN_LIST --> RENDER_TABLE[渲染用户表格]

    %% 搜索/筛选
    RENDER_TABLE --> SEARCH[搜索框输入 username]
    SEARCH --> SET_PARAMS[setParams → 触发重新请求]
    RENDER_TABLE --> FILTER_STATUS[状态筛选 status]
    FILTER_STATUS --> SET_PARAMS
    RENDER_TABLE --> PAGINATION[翻页 pageNum/pageSize]
    PAGINATION --> SET_PARAMS

    %% 创建用户
    RENDER_TABLE --> CREATE_CLICK[点击新建用户]
    CREATE_CLICK --> FILL_FORM[填写表单<br/>username, nickname, password<br/>email, deptId, roleIds]
    FILL_FORM --> SUBMIT_CREATE[POST /sys-users]
    SUBMIT_CREATE --> SVC_CREATE[SysUserService.create]
    SVC_CREATE --> HASH_PASS[bcrypt.hash password]
    HASH_PASS --> CHECK_UNIQUE{P2002?}
    CHECK_UNIQUE -->|重复| ERR_CONFLICT[throw ConflictException<br/>用户名已存在]
    CHECK_UNIQUE -->|通过| CREATE_USER[Prisma.sysUser.create]
    CREATE_USER --> HAS_ROLES{有 roleIds?}
    HAS_ROLES -->|是| VALIDATE_ROLES{角色都存在?}
    VALIDATE_ROLES -->|否| ERR_ROLES[throw BadRequestException<br/>部分角色不存在]
    VALIDATE_ROLES -->|是| LINK_ROLES[sysUserRole.createMany]
    HAS_ROLES -->|否| DONE_CREATE[返回用户对象]
    LINK_ROLES --> DONE_CREATE
    DONE_CREATE --> REFRESH[刷新列表]

    %% 删除用户
    RENDER_TABLE --> DEL_CLICK[点击删除]
    DEL_CLICK --> CONFIRM[确认弹窗]
    CONFIRM -->|确认| API_DEL[DELETE /sys-users/:id]
    API_DEL --> SVC_REMOVE[SysUserService.remove]
    SVC_REMOVE --> CHECK_EXIST{用户存在?}
    CHECK_EXIST -->|否| ERR_NOT_FOUND[throw NotFoundException]
    CHECK_EXIST -->|是| TX_REMOVE[事务: 清除角色关联 + 逻辑删除 + 清缓存]
    TX_REMOVE --> REFRESH
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `sys-user.service.test.ts` | list(5), create(4), update(4), remove(2) |
| `controller/sys-user.controller-spec.ts` | GET/POST/PATCH/DELETE /sys-users |
| `users.test.tsx` | 渲染列表、搜索、筛选、刷新 |
| `user-crud.spec.ts` (Playwright) | 列表显示、搜索、状态筛选 |

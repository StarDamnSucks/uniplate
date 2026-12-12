# 角色权限管理流程

## 角色 CRUD + 菜单分配 + 数据权限

```mermaid
flowchart TD
    %% 角色列表
    ENTER[进入角色管理页] --> API_LIST[GET /sys-roles<br/>?pageNum&pageSize&roleName&status]
    API_LIST --> RENDER_TABLE[渲染角色表格]

    %% 创建角色
    RENDER_TABLE --> CREATE[新建角色]
    CREATE --> FILL[填写 roleName, roleKey<br/>roleSort, dataScope, status]
    FILL --> SUBMIT[POST /sys-roles]
    SUBMIT --> SVC_CREATE[SysUserService.create]
    SVC_CREATE --> CHECK_PK{roleKey 重复?}
    CHECK_PK -->|P2002| ERR[throw ConflictException]
    CHECK_PK -->|通过| INSERT[Prisma.sysRole.create]
    INSERT --> REFRESH[刷新列表]

    %% 更新角色
    RENDER_TABLE --> EDIT[编辑角色]
    EDIT --> UPDATE_FORM[修改字段]
    UPDATE_FORM --> SUBMIT_UP[PATCH /sys-roles/:id]
    SUBMIT_UP --> SVC_UPDATE[SysRoleService.update]
    SVC_UPDATE --> PRISMA_UP[Prisma.sysRole.update]
    PRISMA_UP --> CACHE_CHECK{dataScope 或<br/>status 变更?}
    CACHE_CHECK -->|是| CLEAR_CACHE[清除关联用户权限缓存<br/>clearUserPermissionCache]
    CACHE_CHECK -->|否| DONE_UP[返回更新结果]
    CLEAR_CACHE --> DONE_UP

    %% 删除角色
    RENDER_TABLE --> DEL[删除角色]
    DEL --> SVC_REMOVE[SysRoleService.remove]
    SVC_REMOVE --> CHECK_SYS{系统内置角色?}
    CHECK_SYS -->|admin| ERR_SYS[throw ConflictException<br/>系统内置角色不允许删除]
    CHECK_SYS -->|否| CHECK_BIND{有用户关联?}
    CHECK_BIND -->|有| ERR_BIND[throw ConflictException<br/>有 N 个用户关联]
    CHECK_BIND -->|无| TX_DEL[事务: 清除菜单关联 + 逻辑删除]

    %% 菜单分配
    RENDER_TABLE --> ASSIGN[分配菜单]
    ASSIGN --> GET_MENUS[GET /sys-roles/:id/menus<br/>获取已关联菜单ID]
    GET_MENUS --> MENU_TREE[显示菜单树<br/>GET /sys-menus/tree]
    MENU_TREE --> SELECT[勾选菜单]
    SELECT --> SUBMIT_MENUS[PUT /sys-roles/:id/menus<br/>body: {menuIds}]
    SUBMIT_MENUS --> SVC_ASSIGN[SysRoleService.assignMenus]
    SVC_ASSIGN --> VALIDATE_MENUS{菜单ID 都有效?}
    VALIDATE_MENUS -->|否| ERR_MENU[throw BadRequestException<br/>部分菜单不存在]
    VALIDATE_MENUS -->|是| TX_ASSIGN[事务: 删除旧关联 + 创建新关联]
    TX_ASSIGN --> CLEAR_CACHE2[清除关联用户权限缓存]
    CLEAR_CACHE2 --> DONE_ASSIGN[返回 success]

    %% 数据权限级别
    subgraph 数据权限级别
        S1[1: 全部数据]
        S2[2: 自定义部门]
        S3[3: 本部门]
        S4[4: 本部门及以下]
        S5[5: 仅本人]
    end
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `sys-role.service.test.ts` | list(1), create(2), update(5), remove(4), getRoleMenus(3), assignMenus(4) |
| `controller/sys-role.controller-spec.ts` | GET/POST/PATCH/DELETE, GET/PUT menus |
| `data-scope.test.ts` | 5 级数据权限 + Scope 4 子部门匹配 |
| `permissions.guard.test.ts` | 权限校验、管理员绕过、禁用用户拒绝 |
| `role-crud.spec.ts` (Playwright) | 列表、新建对话框、搜索 |

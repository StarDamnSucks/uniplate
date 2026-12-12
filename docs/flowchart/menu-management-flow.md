# 菜单管理流程

## 菜单树 CRUD

```mermaid
flowchart TD
    %% 菜单树查询
    ENTER[进入菜单管理页] --> USE_LIST[useList<br/>fetcher: getMenuTree]
    USE_LIST --> API_TREE[GET /sys-menus/tree]
    API_TREE --> SVC_TREE[SysMenuService.tree]
    SVC_TREE --> QUERY[Prisma 查询所有未删除菜单]
    QUERY --> BUILD[buildTree 构建嵌套结构]
    BUILD --> RENDER[渲染可展开树形表格]

    %% 菜单类型
    subgraph 菜单类型
        T0[0: 目录 — 侧边栏分组]
        T1[1: 菜单 — 可点击页面]
        T2[2: 按钮 — 权限标识]
    end

    %% 创建菜单
    RENDER --> CREATE[新增子菜单]
    CREATE --> FILL[填写 menuName, menuType<br/>parentId, path, permission<br/>orderNum, status]
    FILL --> SUBMIT[POST /sys-menus]
    SUBMIT --> SVC_CREATE[SysMenuService.create]
    SVC_CREATE --> CHECK_PARENT{parentId > 0?<br/>父菜单存在?}
    CHECK_PARENT -->|不存在| ERR[throw BadRequestException]
    CHECK_PARENT -->|通过| INSERT[Prisma.sysMenu.create]
    INSERT --> REFRESH[刷新菜单树]

    %% 更新菜单
    RENDER --> EDIT[编辑菜单]
    EDIT --> UPDATE[PATCH /sys-menus/:id]
    UPDATE --> SVC_UPDATE[SysMenuService.update]
    SVC_UPDATE --> CHECK_CYCLE{自引用或循环?}
    CHECK_CYCLE -->|是| ERR_CYCLE[throw BadRequestException]
    CHECK_CYCLE -->|否| PRISMA_UP[Prisma.sysMenu.update]
    PRISMA_UP --> REFRESH

    %% 删除菜单
    RENDER --> DEL[删除菜单]
    DEL --> SVC_REMOVE[SysMenuService.remove]
    SVC_REMOVE --> CHECK_CHILD{有子菜单?}
    CHECK_CHILD -->|是| ERR_CHILD[throw ConflictException<br/>存在子菜单不允许删除]
    CHECK_CHILD -->|否| CHECK_ROLE{有角色关联?}
    CHECK_ROLE -->|有| ERR_ROLE[throw ConflictException]
    CHECK_ROLE -->|无| DELETE[逻辑删除]
    DELETE --> REFRESH
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `sys-menu.service.test.ts` | tree(3), create(2), update(3), remove(4) |
| `controller/sys-menu.controller-spec.ts` | GET tree, POST, PATCH, DELETE |

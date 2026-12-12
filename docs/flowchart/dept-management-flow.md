# 部门管理流程

## 部门树 CRUD + 子部门级联

```mermaid
flowchart TD
    %% 部门树查询
    ENTER[进入部门管理页] --> USE_LIST[useList<br/>fetcher: getDeptList]
    USE_LIST --> API[GET /sys-depts]
    API --> SVC[SysDeptService.list]
    SVC --> QUERY[Prisma 查询 + buildTree]
    QUERY --> RENDER[渲染树形表格]

    %% 创建部门
    RENDER --> CREATE[新增子部门]
    CREATE --> FILL[填写 deptName, parentId<br/>orderNum, leader, phone, email]
    FILL --> SUBMIT[POST /sys-depts]
    SUBMIT --> SVC_CREATE[SysDeptService.create]
    SVC_CREATE --> CHECK_PARENT{父部门存在?}
    CHECK_PARENT -->|不存在| ERR[throw BadRequestException]
    CHECK_PARENT -->|通过| INSERT[Prisma.sysDept.create]
    INSERT --> REFRESH[刷新部门树]

    %% 更新部门（含 ancestors 级联）
    RENDER --> EDIT[编辑部门]
    EDIT --> UPDATE[PATCH /sys-depts/:id]
    UPDATE --> SVC_UPDATE[SysDeptService.update]
    SVC_UPDATE --> CHECK_SELF{移到自己或<br/>子部门下?}
    CHECK_SELF -->|是| ERR_CYCLE[throw BadRequestException<br/>不允许循环引用]
    CHECK_SELF -->|否| PRISMA_UP[Prisma.sysDept.update]
    PRISMA_UP --> CASCADE{parentId 变更?}
    CASCADE -->|是| UPDATE_ANCESTORS[级联更新子部门 ancestors<br/>updateChildAncestors]
    CASCADE -->|否| DONE[返回更新结果]
    UPDATE_ANCESTORS --> DONE

    %% 删除部门
    RENDER --> DEL[删除部门]
    DEL --> SVC_REMOVE[SysDeptService.remove]
    SVC_REMOVE --> CHECK_CHILD{有子部门?}
    CHECK_CHILD -->|是| ERR_CHILD[throw ConflictException]
    CHECK_CHILD -->|否| CHECK_USER{有用户绑定?}
    CHECK_USER -->|有| ERR_USER[throw ConflictException]
    CHECK_USER -->|无| DELETE[逻辑删除]
    DELETE --> REFRESH
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `sys-dept.service.test.ts` | list(2), create(5), update(5), remove(3) — 含循环引用、ancestors 级联 |
| `controller/sys-dept.controller-spec.ts` | GET/POST/PATCH/DELETE |

# 日志管理流程

## 操作日志 + 登录日志查询与清理

```mermaid
flowchart TD
    %% 操作日志
    ENTER_OP[进入操作日志页] --> API_OP[GET /sys-logs/operations<br/>?pageNum&pageSize&title&operName&businessType&status]
    API_OP --> SVC_OP[SysLogService.getOperationLogs]
    SVC_OP --> QUERY_OP[Prisma 分页查询]
    QUERY_OP --> RENDER_OP[渲染操作日志表格]

    RENDER_OP --> FILTER_OP[按标题/操作人/业务类型/状态筛选]
    FILTER_OP --> SET_PARAMS[setParams → 重新请求]

    RENDER_OP --> DEL_OP[删除单条]
    DEL_OP --> API_DEL[DELETE /sys-logs/operations/:id]
    API_DEL --> SVC_DEL[SysLogService.deleteOperationLog]
    SVC_DEL --> CHECK_EXIST{日志存在?}
    CHECK_EXIST -->|否| ERR[throw NotFoundException]
    CHECK_EXIST -->|是| DELETE[逻辑删除]

    RENDER_OP --> BATCH_OP[批量清理]
    BATCH_OP --> PICK_DATE[选择截止日期]
    PICK_DATE --> SUBMIT_BATCH[DELETE /sys-logs/operations/batch<br/>?beforeDate]
    SUBMIT_BATCH --> SVC_BATCH[SysLogService.batchDeleteOperationLogs]
    SVC_BATCH --> CHECK_DATE{beforeDate 是<br/>未来日期?}
    CHECK_DATE -->|是| ERR_DATE[throw BadRequestException<br/>不能是未来日期]
    CHECK_DATE -->|否| BATCH_DELETE[Prisma.updateMany<br/>逻辑删除]

    %% 登录日志
    ENTER_LOGIN[进入登录日志页] --> API_LOGIN[GET /sys-logs/logins<br/>?pageNum&pageSize&username&ipaddr&status]
    API_LOGIN --> RENDER_LOGIN[渲染登录日志表格]

    RENDER_LOGIN --> DEL_LOGIN[删除 / 批量清理]
    DEL_LOGIN --> SAME_FLOW[同操作日志流程]
```

## 测试用例映射

| 测试文件 | 覆盖场景 |
|----------|---------|
| `sys-log.service.test.ts` | getOperationLogs(5), deleteOperationLog(1), batchDeleteOperationLogs(2), getLoginLogs(2), deleteLoginLog(1), batchDeleteLoginLogs(2) |
| `controller/sys-log.controller-spec.ts` | 全部 6 个端点 |

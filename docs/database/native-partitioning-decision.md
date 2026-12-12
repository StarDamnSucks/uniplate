# 日志原生分区与部门 ltree：暂缓决策

> 日期：2026-11-01  
> 状态：Deferred（暂缓）  
> 相关批次：C2 日志归档、B/D1 树结构加固  
> 复审时间：2027-05-01 或触发阈值达成时

## 1. 背景

数据库审查曾提出两个较大的结构优化：

1. `sys_operation_log` / `sys_login_info` 按月 RANGE 分区，保留策略改为 `DROP PARTITION`。
2. `sys_dept.ancestors` 改为 `ltree` + GiST，优化数据权限 scope=4 查询。

C2 已通过“在线表 + 归档表 + 分批搬移”解决日志无限增长；B/D1 已通过触发器 + `CYCLE` 解决树结构完整性。当前没有足够证据证明原生分区或 ltree 的收益大于改造成本。

## 2. 当前方案

### 日志

- 在线表：`sys_operation_log`、`sys_login_info`，保留 `LOG_RETENTION_DAYS`。
- 归档表：`sys_operation_log_archive`、`sys_login_info_archive`，默认永久保留。
- 每日 03:00 按 `LOG_ARCHIVE_BATCH_SIZE` 分批搬移；`FOR UPDATE SKIP LOCKED` 多实例安全。
- 在线表索引已精简，归档表只保留时间/用户名索引。

### 部门树

- `parent_id = 0` 哨兵。
- 自指 CHECK + 父存在/环检测触发器 + STATEMENT 级 advisory lock。
- 软删除守卫触发器。
- 递归 CTE 使用 `CYCLE` 兜底。

## 3. 暂缓原因

### 原生时间分区

- PostgreSQL 要求分区表的唯一约束包含分区键，主键需改为 `(operation_id, operation_time)`。
- Prisma `@id` 无法表达复合分区键，`findUnique(operationId)`、`delete(operationId)`、详情接口和清理逻辑都要改。
- E2E 建库、`migrate diff`、`db push` 与分区 DDL 的兼容性需要额外治理。
- 当前归档方案已把在线表限制在保留窗口内，原生分区的边际收益不足以抵消风险。

### ltree

- 当前部门规模小，scope=4 通过缓存全量部门 + ancestors 字符串匹配即可。
- ltree 需要新增列、回填、双写/迁移、GiST 索引和查询重写。
- 收益只在部门数量大、树查询频繁时显现。

## 4. 触发阈值

满足任一条件时重新评估：

### 日志原生分区

- 在线日志表持续超过 **1000 万行/月**，或单表 > 1 亿行。
- 日志列表/计数 P95 > 500ms，且索引优化与归档后仍无改善。
- autovacuum 长期跟不上，死元组占比 > 20%。
- 保留窗口缩短到 < 30 天，但写入量仍导致在线表过大。
- 合规要求按分区快速删除/保留。

### 部门 ltree

- `sys_dept` 活跃节点 > 10,000。
- scope=4 查询成为主要慢查询，P95 > 200ms。
- 部门移动/树查询频率显著上升，缓存全量部门不再可接受。

## 5. 未来迁移草案

### 原生时间分区

1. 新建分区父表，复合主键 `(operation_id, operation_time)`。
2. 双写/回填历史数据，校验行数与校验和。
3. 改造 `SysLogService`：详情/删除使用 `findFirst`/`deleteMany` 或携带时间。
4. 保留任务改为 `DROP PARTITION`/`DETACH PARTITION`。
5. E2E 建库改为 `migrate deploy`。
6. 灰度切换并保留回滚路径。

### ltree

1. 新增 `ancestors_path ltree` 与 GiST 索引。
2. 回填现有 `ancestors`。
3. 写入路径双写，scope=4 改用 `@>` 查询。
4. 校验一致后移除旧字符串字段。

## 6. 当前风险与缓解

- 归档表默认永久增长：按合规周期手工清理。
- 在线表仍会随保留窗口增长：监控行数、表/索引大小、autovacuum。
- 树并发锁串行化树写入：树变更频率低，可接受。
- create 与 update(parentId) 已在同一 advisory-lock 事务内完成父读取、ancestors 计算与写入；仅 update 的重名预检仍在锁外，由唯一索引兜底。

## 7. 监控信号

- `sys_operation_log` / `sys_login_info` 行数、表/索引大小、死元组比例。
- 日志列表/计数 P95、慢查询。
- `sys_dept` 活跃节点数、scope=4 查询耗时。
- autovacuum 最近运行时间与落后情况。

## 8. 决策

暂不实施原生时间分区与 ltree。保留 C2 归档方案与 B/D1 树结构加固；达到触发阈值或复审时间后再立项。

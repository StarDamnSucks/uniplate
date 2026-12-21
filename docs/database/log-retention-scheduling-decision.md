# 日志保留调度：不引入 BullMQ，补齐错过补跑与关闭等待（#359）

- **日期**：2026-12-21
- **来源**：[issue #359](https://github.com/StarDamnSucks/uniplate/issues/359)
- **状态**：已决策并落地
- **结论**：暂不引入 BullMQ / Redis Stream；在现有 `@nestjs/schedule` Cron + 数据库行锁幂等归档之上，补充持久化的最近成功窗口、启动补跑、按窗口抢占、关闭时协作停止并等待当前批次、失败/补跑指标。

## 背景

原有实现是每天 03:00 的 CronJob，单次运行内最多重试 3 次，归档与清理 SQL 本身按批使用 `FOR UPDATE SKIP LOCKED` + `ON CONFLICT` 幂等写入（见 [日志归档并发控制决策](./log-archive-lock-decision.md)）。缺口在于调度层：

- 任务状态只在进程内，进程在 03:00 不在线就会错过当天，没有补跑。
- 重试只在当前 tick 内，失败后要等第二天。
- 关闭时只停止 Cron，不等待在途批次；随后 `app.close()` 会先断开 Prisma/Redis。
- 没有失败/补跑指标，也没有跨重启的最近成功时间。

## 方案对比

| 方案 | 收益 | 代价/风险 | 结论 |
| --- | --- | --- | --- |
| 1. 引入 BullMQ repeatable job + 失败重试队列 + 历史 | 现成的错过补跑、可见性超时、重试与 UI 生态 | 新增依赖与 Worker 生命周期；需要 Redis 持久化（当前 Redis 仅作缓存且持久化关闭，重启会丢队列）；增加队列运维/告警面；现有单实例每日任务收益有限 | 暂不采纳 |
| 2. Redis Stream + consumer group | 无新 npm 依赖，可持久化执行记录 | 仍需自行实现调度、租约、锁与清理，且同样依赖 Redis 持久化；与 `@nestjs/schedule` 并存带来两套调度语义 | 不采纳 |
| 3. 现有 Cron + Redis 调度状态/窗口抢占 + 协作停止 | 改动局限在日志保留模块与入口编排；保留数据库行锁幂等语义与 Redis 故障时的可用性；无需迁移与新增依赖 | 只有最近成功/失败状态，没有完整任务历史；多实例严格单跑依赖 Redis 可用，Redis 故障时退化为行锁分摊 | **采纳** |

## 落地设计

1. **持久化最近成功/失败窗口**：Redis key `log:retention:state`（`REDIS_KEYS.LOG_RETENTION_STATE`）保存 JSON：`lastSuccessWindow` / `lastSuccessAtMs` 与 `lastFailureWindow` / `lastFailureAtMs` / `lastFailureMessage`（截断）。无 TTL。读取失败或内容损坏按「无历史状态」处理；启动加载时把 `lastSuccessAtMs` 同步到进程内 `last_success_timestamp_seconds` 指标。
2. **按窗口抢占**：`log:retention:claim:{windowKey}` 使用 `SET key token EX 3600 NX` 原子抢占。窗口标识是配置时区（`LOG_RETENTION_TIMEZONE`，默认 `Asia/Shanghai`）下最近到期的本地日期 `YYYY-MM-DD`（调度时间固定 03:00）。
   - 成功：写入 `lastSuccessWindow` 后保留抢占直到 TTL 到期；之后即使锁过期，持久化状态也会让同一窗口的直接触发跳过。
   - 失败或关闭中止：用持有者 token 比较后删除抢占，允许其他实例或下次启动/定时触发重试同一窗口。
   - Redis 不可用：读取视为无历史、抢占降级为放行（`token=null`），依赖既有归档 SQL 的行锁与幂等写入保证每行只处理一次。
3. **启动补跑**：`main.ts` 在开始监听后调用 `LogRetentionService.catchUpMissedWindow()`（不阻塞启动）。若最近到期窗口已成功直接跳过；未成功（含从未成功）则走与定时触发相同的抢占、归档、清理与状态持久化流程。
4. **关闭等待当前批次**：
   - `main.ts` 的优雅关闭 `drains` 增加 `logRetention.drain()`，与操作日志/登录日志 drain 并发，仍在 `app.close()` 释放 Prisma/Redis 之前完成。
   - `drain()` 先停止 Cron 并禁止新触发；仓储在每批开始前检查停止标记，当前批次完成后提前结束，不再开启下一批/下一个日志域。
   - 最多等待 `DEFAULT_LOG_RETENTION_SHUTDOWN_WAIT_MS = 10s`；超时记录告警并继续关闭流程。关闭中止不推进 `lastSuccessWindow`、不计失败次数，并释放窗口抢占，下次启动可重新补跑。
5. **指标**：`/metrics` 新增 Counter `log_archive_failures_total`（重试耗尽或归档/清理最终失败）与 `log_archive_catch_up_runs_total`（启动补跑实际获得执行权的次数）。
6. **保留既有语义**：不重新引入已删除的 Redis 全局长锁；归档与归档表清理仍按批 `FOR UPDATE SKIP LOCKED` + `ON CONFLICT`，手动批量清理路径不受调度状态影响。

## 未覆盖 / 后续可做

- 不提供完整任务历史/执行列表（仅保留最近成功与失败窗口、时间与失败消息）。
- 失败后除当前 tick 的 3 次重试外，不进入独立的延迟重试队列；由下一次启动补跑或次日定时窗口继续处理（归档 SQL 幂等）。
- Redis 当前持久化关闭，Redis 重启丢失调度状态会导致同一窗口再执行一次幂等归档，不会遗漏归档；若未来需要严格跨 Redis 重启的「只执行一次」，应把状态/抢占迁到 PostgreSQL 表或重新评估 Redis 持久化与 BullMQ。

## 验收对应单测

- `packages/system-core/src/log/__tests__/log-retention-window.test.ts`：时区、03:00 边界、跨月/跨年窗口计算。
- `packages/system-core/src/log/__tests__/log-retention-state.test.ts`：状态往返/损坏容错、窗口抢占/释放、Redis 故障降级。
- `packages/system-core/src/log/__tests__/log-retention.service.test.ts`（`调度可靠性与关闭（#359）`）：
  - 错过窗口启动补跑并持久化最近成功窗口；已成功窗口跳过并恢复历史成功时间；
  - 两个实例同一窗口并发触发只执行一次，成功后第三个实例也跳过；
  - 关闭时等待当前批次完成、批次间提前结束且不计失败；
  - 关闭等待超时告警并继续；
  - 重试耗尽累计失败指标、持久化失败窗口并释放抢占，随后同窗口可重试成功。
- `apps/admin-api/test/metrics.test.ts`：新增两个 Counter 的导出。

## 参考

- [log-retention.service.ts](../../packages/system-core/src/log/log-retention.service.ts)
- [log-retention-state.ts](../../packages/system-core/src/log/log-retention-state.ts)
- [log-retention-window.ts](../../packages/system-core/src/log/log-retention-window.ts)
- [log-archive.repository.ts](../../packages/system-core/src/log/log-archive.repository.ts)
- [operations-runbook.md](./operations-runbook.md)

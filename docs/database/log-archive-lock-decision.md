# 日志归档并发控制决策（#225）

- **日期**：2026-12-19
- **来源**：#214 Redis 使用专项审查 → #225
- **状态**：已决策并落地
- **结论**：不引入 PostgreSQL advisory lock；删除 Redis 全局长锁，改用仓储已有的数据库行锁（`FOR UPDATE SKIP LOCKED` + `ON CONFLICT`）。

## 现状

归档与归档表清理原先共用一把 Redis 全局长锁（`lock:log:retention`）：`SET NX EX` 加锁、按 TTL/3 续期、Lua 校验 owner 后释放；Redis 故障时默认降级为不加锁执行，可用 `LOG_ARCHIVE_REQUIRE_LOCK=true` 改为跳过。

但并发正确性原本就不依赖这把锁：

- `LogArchiveRepository.archiveOperationBatch` / `archiveLoginBatch` 在**单条 SQL** 内用 `FOR UPDATE SKIP LOCKED` 选候选行，`INSERT ... ON CONFLICT DO UPDATE` 写入归档表，再只删除本批已确认归档的行；内容指纹不同的主键冲突行不会进入候选。行锁只持续到该语句结束，连接随即回到 Prisma 连接池。
- `purgeArchiveDomain` 同样逐批 `FOR UPDATE SKIP LOCKED`，不持有整轮任务的长事务。
- 批大小不足时，`hasPending*` 会探测是否只是跳过了被并发事务锁住的行，避免把「被锁」误判为「已清空」。
- 归档冲突指标仍走 Redis `INCR`，但失败被吞掉且不参与归档流程；#224 已为其接入 `/metrics` 并加 7 天滚动 TTL，与本决策的锁依赖无关。
- 归档本身按批幂等：同一行只会被一个事务选中；其他实例跳过锁住的行，剩余行留给下一批或下一次运行。当前默认 `DB_CONNECTION_LIMIT=20`、`pool_timeout=10s`，`statement_timeout=30s`；整轮任务最多可达 1000 批，耗时不受单条语句超时约束。
- 生产当前为单副本；运维 Runbook 的 PgBouncer 评估也明确：只使用事务结束后即释放的 `pg_advisory_xact_lock`，不引入会话级 `pg_advisory_lock`。

## 方案对比

| 方案 | 故障域 | 数据库连接占用 | 可观测性 | 改动量 | 结论 |
| --- | --- | --- | --- | --- | --- |
| 1. 保留 Redis 锁，补指标与告警 | 互斥仍依赖 Redis：故障时默认失去串行，设 `LOG_ARCHIVE_REQUIRE_LOCK=true` 则停掉保留策略 | 不额外占数据库连接；每轮有 Redis SET/续期/释放往返 | 需要新增抢锁失败、是否降级、续期丢失等指标与告警；当前只有 warn 日志，锁 TTL/owner 是一套额外状态 | 小（指标、告警、文档），但继续保留约 180 行锁服务及其测试和 TTL 逻辑 | 不采纳 |
| 2. 会话级 `pg_try_advisory_lock` + 专用连接 | 去掉 Redis 依赖；锁绑定在一条数据库连接上，连接中断即丢锁，任务可能继续无锁执行 | 整轮任务独占一条连接（分钟级），挤占连接池；若复用连接池还有锁残留到复用连接的风险，需额外的裸连接管理与释放 | 需查询 `pg_locks` 或自建持有状态，并额外观测专用连接健康；不比其他方案更简单 | 最大：新增连接生命周期、异常断开处理、测试，并移除 Redis 锁与配置 | 不采纳 |
| 3. 既有数据库行锁（`FOR UPDATE SKIP LOCKED` + `ON CONFLICT`） | 只依赖本就需要可用的 PostgreSQL；Redis 故障与归档无关 | 不额外占用：每批一条语句持有行锁到语句结束，语句之间连接照常归还连接池 | 既有每轮归档/清理条数日志、达到最大批次告警、`truncated`/`conflicted` 结果与清理任务状态即可判断进度；没有 TTL、owner 丢失这类锁状态 | 小到中：删除锁服务（181 行）、环境变量、Redis key 及调用/测试，SQL 不变 | **采纳** |

补充：把事务级 advisory lock 拉长到覆盖整轮任务，会同时持有一个长事务和一条连接，带来快照/膨胀与连接池风险，因此也不作为选项。

## 决策理由

1. **锁本来就不是正确性边界**：原来的 Redis 锁只减少多实例同时扫描时的重复工作，且默认在 Redis 故障时就降级为无锁。真正的互斥由每批 SQL 的行锁和幂等写入保证。把行锁当成唯一并发控制后，故障依赖、TTL 估算、续期、owner 校验都可去掉。
2. **advisory lock 的代价与问题不匹配**：整轮任务长、批次数可配置，会话级锁要独占专用连接且与后续 transaction pooling 的约束冲突；事务级锁则要持有长事务。仅在少数批之间需要协调的场景，不应增加这类连接绑定。
3. **多副本行为可接受**：多个实例可能同时扫描，但 `SKIP LOCKED` 会把已处理的行让给其他事务，每行仍只归档一次；它们分摊批次，不会产生重复写入或误删。原来对「整轮只跑一个」的收益只是省掉并行扫描，不是数据安全。
4. **行为变化**：并发的手动批量清理不再因为「锁被占用」返回冲突，而是与定时任务分摊批次；最终每个任务的结果只统计自己处理的行，可能需要再次运行才能清空积压（`truncated` 与积压告警会提示）。这符合清理任务的幂等语义。

## 实施与验证

- 删除 `LogArchiveLockService`，`LogRetentionService` 不再注入/获取全局锁；`archiveBefore`/`purgeArchiveBefore` 去掉 `throwOnBusy` 与锁分支。
- 删除 `LOG_ARCHIVE_REQUIRE_LOCK` 配置项（含 schema 与测试）及 Redis key 契约 `lock:log:retention`。
- 同步从 Redis `app` 用户 ACL（`docker/redis-entrypoint.sh`）与运维文档移除已无用的 `lock:*` 顶层前缀。
- 保留并继续依赖归档 SQL 中的 `FOR UPDATE SKIP LOCKED`、`ON CONFLICT`、内容指纹冲突探测和 `hasPending*` 复探。
- 行为与安全依据、运维说明已同步到 [operations-runbook.md](./operations-runbook.md) 第 4 节。
- 归档冲突指标（#224 已接入 `/metrics` 并加 7 天滚动 TTL）不随本决策改动；它与归档互斥无关。
- 验证（2026-12-19，合并最新 main 后重跑）：system-core 1009 项、server-core 350 项、admin-api 223 项、database 18 项单测与 248 项脚本测试全部通过；`pnpm check:structure`、`pnpm check:test-types`、改动文件 ESLint 与各包 typecheck 通过；`login-log.spec.ts` + `operation-log-advanced.spec.ts` 相关 E2E 16 项通过。

## 参考

- [log-retention.service.ts](../../packages/system-core/src/log/log-retention.service.ts)
- [log-archive.repository.ts](../../packages/system-core/src/log/log-archive.repository.ts)
- [operations-runbook.md](./operations-runbook.md)

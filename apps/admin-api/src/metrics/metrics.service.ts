/**
 * @file Prometheus 指标服务
 *
 * 注册进程默认指标、HTTP RED、依赖（DB 连接池/查询耗时、Redis 状态/延迟）
 * 与后台作业（日志投递、归档 Cron、RBAC 缓存补偿）的 USE 指标。
 * 仅在 METRICS_ENABLED=true 时通过 /metrics 暴露。
 */

import { Injectable, OnModuleDestroy, Optional } from "@nestjs/common";
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from "prom-client";
import { getEnv } from "@/config/env";
import {
  OPERATION_LOG_STATS,
  PrismaService,
  type PrismaPoolMetrics,
  registerPrismaQueryObserver,
  registerRedisCommandObserver,
  RedisService,
  THROTTLER_FALLBACK_STATS,
  THROTTLER_REJECTED_STATS,
} from "@uniplate/server-core";
import {
  GEO_LOOKUP_STATS,
  LOG_ARCHIVE_CONFLICT_METRIC,
  LOG_ARCHIVE_STATS,
  LOGIN_LOG_STATS,
  RBAC_CACHE_STATS,
  registerGeoLookupObserver,
} from "@uniplate/system-core";
import type { WebVitalMetric, WebVitalRoute } from "@uniplate/contracts";
import {
  buildRedisRuntimeSnapshot,
  parseRedisInfo,
  type RedisRuntimeSnapshot,
} from "./redis-info";

/** Geo 归属地查询在指标里的依赖标签 */
const IP_GEO_DEPENDENCY = "ip_geo";

@Injectable()
export class MetricsService implements OnModuleDestroy {
  private readonly registry = new Registry();

  /** 跨包观测器的注销函数（应用关闭/测试清理时调用） */
  private readonly unregisterObservers: Array<() => void> = [];

  /**
   * 启动时读取一次校验后的配置
   *
   * 指标开关在进程生命周期内不变；每条请求都重新校验 env 会让高频
   * `observe()` 承担不必要的解析开销。
   */
  private readonly config = getEnv();

  private readonly httpRequests = new Counter({
    name: "http_requests_total",
    help: "HTTP 请求总数",
    labelNames: ["method", "route", "status"],
    registers: [this.registry],
  });

  private readonly httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP 请求耗时（秒）",
    labelNames: ["method", "route", "status"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });

  /** Prisma 查询耗时（毫秒 → 秒），标签只保留 SQL 操作类型白名单 */
  private readonly dbQueryDuration = new Histogram({
    name: "db_query_duration_seconds",
    help: "Prisma 查询耗时（秒，按 SQL 操作类型）",
    labelNames: ["operation"],
    buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });

  /** Redis 命令往返耗时，标签只保留 RedisService 固定白名单命令名 */
  private readonly redisCommandDuration = new Histogram({
    name: "redis_command_duration_seconds",
    help: "Redis 命令往返耗时（秒，按命令类型）",
    labelNames: ["command"],
    buckets: [0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
    registers: [this.registry],
  });

  /**
   * 外部依赖调用指标
   *
   * 目前只有登录 IP 归属地查询（IP_GEO_API_URL）。观测回调由 system-core
   * 在每次查询结束后触发，结果标签固定为 success / failure / skipped；
   * skipped 表示熔断短路，没有真实请求，因此不计入耗时直方图。
   */
  private readonly externalDependencyRequests = new Counter({
    name: "external_dependency_requests_total",
    help: "外部依赖调用总数（按依赖与结果）",
    labelNames: ["dependency", "outcome"],
    registers: [this.registry],
  });

  private readonly externalDependencyDuration = new Histogram({
    name: "external_dependency_duration_seconds",
    help: "外部依赖调用耗时（秒，按依赖与结果）",
    labelNames: ["dependency", "outcome"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 1.5, 2.5, 5],
    registers: [this.registry],
  });

  /** 熔断状态：打开或半开探测中都视为 1，closed 为 0 */
  private readonly externalDependencyCircuitOpen = new Gauge({
    name: "external_dependency_circuit_open",
    help: "外部依赖熔断是否打开（1=打开或半开探测中）",
    labelNames: ["dependency"],
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(
        { dependency: IP_GEO_DEPENDENCY },
        GEO_LOOKUP_STATS.circuitState === "closed" ? 0 : 1,
      );
    },
  });

  /**
   * Prisma 连接池指标
   *
   * 在 /metrics 抓取时按需调用 `$metrics` 刷新；读取失败时保留上一次
   * 采样值，避免数据库短暂不可达被误报成「连接池归零」。
   */
  private poolMetrics: PrismaPoolMetrics | null = null;

  private readonly poolConnectionsOpen = this.createPoolGauge(
    "db_pool_connections_open",
    "Prisma 连接池已打开的连接数",
    () => this.poolMetrics?.open ?? 0,
  );

  private readonly poolConnectionsUsed = this.createPoolGauge(
    "db_pool_connections_used",
    "Prisma 连接池中正在使用的连接数",
    () => this.poolMetrics?.used ?? 0,
  );

  private readonly poolConnectionsAvailable = this.createPoolGauge(
    "db_pool_connections_available",
    "Prisma 连接池中空闲可用的连接数",
    () => this.poolMetrics?.available ?? 0,
  );

  private readonly poolConnectionsWaiting = this.createPoolGauge(
    "db_pool_connections_waiting",
    "等待获取连接的查询数（持续大于 0 表示连接池已打满）",
    () => this.poolMetrics?.waiting ?? 0,
  );

  /**
   * Redis 运行指标
   *
   * 与连接池相同，在 /metrics 抓取时按需读取 INFO + SLOWLOG LEN；
   * 读取失败时保留上一次快照，只把 redis_up 置 0，避免短暂的
   * Redis 抖动让整块序列消失或误报内存归零。
   */
  private redisSnapshot: RedisRuntimeSnapshot | null = null;

  /** 当前是否能读到 Redis（1=是）。失败不是「保留旧值」的一部分 */
  private redisReachable = 0;

  /** 最近一次抓取时 PING 的往返耗时（秒） */
  private redisPingDurationSeconds = 0;

  private readonly redisUp = this.createRedisGauge(
    "redis_up",
    "Redis 是否可读取（1=是）",
    () => this.redisReachable,
  );

  private readonly redisPingDuration = this.createRedisGauge(
    "redis_ping_duration_seconds",
    "最近一次抓取时 PING Redis 的往返耗时（秒）",
    () => this.redisPingDurationSeconds,
  );

  private readonly redisMemoryUsed = this.createRedisGauge(
    "redis_memory_used_bytes",
    "Redis 已用内存（字节）",
    () => this.redisSnapshot?.usedMemoryBytes ?? 0,
  );

  private readonly redisMemoryRss = this.createRedisGauge(
    "redis_memory_rss_bytes",
    "Redis 进程 RSS（字节）",
    () => this.redisSnapshot?.rssMemoryBytes ?? 0,
  );

  private readonly redisMemoryPeak = this.createRedisGauge(
    "redis_memory_peak_bytes",
    "Redis 历史峰值内存（字节）",
    () => this.redisSnapshot?.peakMemoryBytes ?? 0,
  );

  private readonly redisMemoryMax = this.createRedisGauge(
    "redis_memory_max_bytes",
    "Redis maxmemory 上限（字节，0=未设置）",
    () => this.redisSnapshot?.maxMemoryBytes ?? 0,
  );

  private readonly redisMemoryUsedRatio = this.createRedisGauge(
    "redis_memory_used_ratio",
    "Redis 内存水位（used_memory / maxmemory，未设置上限时为 0）",
    () => this.redisSnapshot?.memoryUsedRatio ?? 0,
  );

  private readonly redisFragmentationRatio = this.createRedisGauge(
    "redis_memory_fragmentation_ratio",
    "Redis 内存碎片率（RSS / used_memory）",
    () => this.redisSnapshot?.fragmentationRatio ?? 0,
  );

  private readonly redisConnectedClients = this.createRedisGauge(
    "redis_connected_clients",
    "Redis 当前客户端连接数",
    () => this.redisSnapshot?.connectedClients ?? 0,
  );

  private readonly redisRejectedConnections = this.createCounter(
    "redis_rejected_connections_total",
    "Redis 因 maxclients 拒绝的连接累计数",
    () => this.redisSnapshot?.rejectedConnections ?? 0,
  );

  private readonly redisEvictedKeys = this.createCounter(
    "redis_evicted_keys_total",
    "Redis 淘汰的 key 累计数（noeviction 下应恒为 0）",
    () => this.redisSnapshot?.evictedKeys ?? 0,
  );

  private readonly redisErrorReplies = this.createCounter(
    "redis_error_replies_total",
    "Redis 命令错误回复累计数（含 OOM）",
    () => this.redisSnapshot?.errorReplies ?? 0,
  );

  private readonly redisOomErrors = this.createCounter(
    "redis_oom_errors_total",
    "Redis OOM 错误累计数",
    () => this.redisSnapshot?.oomErrors ?? 0,
  );

  private readonly redisSlowlogLength = this.createRedisGauge(
    "redis_slowlog_length",
    "Redis 慢日志当前条数（受 slowlog-max-len 截断）",
    () => this.redisSnapshot?.slowlogLength ?? 0,
  );

  private readonly redisAofRewriteInProgress = this.createRedisGauge(
    "redis_aof_rewrite_in_progress",
    "Redis AOF 重写是否进行中（1=是）",
    () => this.redisSnapshot?.aofRewriteInProgress ?? 0,
  );

  private readonly redisAofLastWriteStatus = this.createRedisGauge(
    "redis_aof_last_write_status",
    "Redis AOF 最近一次写盘状态（1=ok，0=err）",
    () => this.redisSnapshot?.aofLastWriteStatus ?? 1,
  );

  private readonly redisRdbLastBgsaveStatus = this.createRedisGauge(
    "redis_rdb_last_bgsave_status",
    "Redis RDB 最近一次 bgsave 状态（1=ok，0=err）",
    () => this.redisSnapshot?.rdbLastBgsaveStatus ?? 1,
  );

  private readonly redisRdbLastCowSize = this.createRedisGauge(
    "redis_rdb_last_cow_size_bytes",
    "Redis 最近一次 RDB bgsave 的 fork/COW 内存（字节）",
    () => this.redisSnapshot?.rdbLastCowSizeBytes ?? 0,
  );

  /**
   * 日志归档冲突累计数
   *
   * 计数由归档任务写入 Redis（7 天滚动 TTL），抓取时读取；以 Counter
   * 类型导出，TTL 过期或 Redis 重启归零时按 counter reset 处理。读失败
   * 时保留上一次采样值，避免短暂的 Redis 抖动把冲突数误报成 0。
   */
  private archiveConflictCount = 0;

  private readonly logArchiveConflicts = this.createCounter(
    "log_archive_conflict_total",
    "日志归档冲突累计数（主键相同但内容不同而跳过的行，Redis 计数 7 天滚动）",
    () => this.archiveConflictCount,
  );

  /** 日志归档 Cron 最近一次成功时间（Unix 秒）；Alertmanager 规则依赖此指标 */
  private readonly logArchiveLastSuccess = this.createStatGauge(
    "log_archive_last_success_timestamp_seconds",
    "最近一次日志归档 Cron 完整成功完成的 Unix 时间戳（秒，0=尚未成功）",
    () => LOG_ARCHIVE_STATS.lastSuccessTimestampSeconds,
  );

  /** 日志归档 Cron 最近一次运行耗时（秒，成功或失败均更新） */
  private readonly logArchiveDuration = this.createStatGauge(
    "log_archive_last_duration_seconds",
    "最近一次日志归档 Cron 运行耗时（秒）",
    () => LOG_ARCHIVE_STATS.lastDurationSeconds,
  );

  /** 日志归档 Cron 是否正在运行 */
  private readonly logArchiveRunning = this.createStatGauge(
    "log_archive_running",
    "日志归档 Cron 是否正在运行（1=运行中）",
    () => (LOG_ARCHIVE_STATS.running ? 1 : 0),
  );

  /** 当前运行已持续的时间，持续增长表示任务卡死 */
  private readonly logArchiveRunningDuration = this.createStatGauge(
    "log_archive_running_duration_seconds",
    "日志归档 Cron 当前运行已持续的秒数（未运行时为 0）",
    () =>
      LOG_ARCHIVE_STATS.running && LOG_ARCHIVE_STATS.runningStartedAtMs > 0
        ? Math.max(
            0,
            (Date.now() - LOG_ARCHIVE_STATS.runningStartedAtMs) / 1000,
          )
        : 0,
  );

  /** 定时归档累计移出在线表的行数（按日志域） */
  private readonly logArchiveArchivedRows = this.createDomainCounter(
    "log_archive_archived_rows_total",
    "日志归档 Cron 累计移出在线表的行数",
    () => ({
      operation: LOG_ARCHIVE_STATS.archivedOperationRows,
      login: LOG_ARCHIVE_STATS.archivedLoginRows,
    }),
  );

  /** 定时清理归档表累计删除的行数（按日志域） */
  private readonly logArchivePurgedRows = this.createDomainCounter(
    "log_archive_purged_rows_total",
    "日志归档 Cron 累计清理归档表的行数",
    () => ({
      operation: LOG_ARCHIVE_STATS.purgedOperationRows,
      login: LOG_ARCHIVE_STATS.purgedLoginRows,
    }),
  );

  /** 日志归档 Cron 最终失败的运行次数 */
  private readonly logArchiveFailures = this.createCounter(
    "log_archive_failures_total",
    "日志归档 Cron 最终失败的运行次数（在线归档或归档表清理失败）",
    () => LOG_ARCHIVE_STATS.failedRuns,
  );

  /** 启动时检测到错过窗口而补跑的累计次数 */
  private readonly logArchiveCatchUpRuns = this.createCounter(
    "log_archive_catch_up_runs_total",
    "日志归档 Cron 启动时检测到错过窗口并补跑的累计次数",
    () => LOG_ARCHIVE_STATS.catchUpRuns,
  );

  private readonly redisAofLastCowSize = this.createRedisGauge(
    "redis_aof_last_cow_size_bytes",
    "Redis 最近一次 AOF 重写的 fork/COW 内存（字节）",
    () => this.redisSnapshot?.aofLastCowSizeBytes ?? 0,
  );

  /**
   * 限流降级状态
   *
   * 进程内兜底的计数无法跨实例共享，用 Gauge 在采集时读取
   * server-core 的共享统计，避免两个包之间引入 prom-client 依赖。
   */
  private readonly throttlerFallbackActive = new Gauge({
    name: "http_throttler_fallback_active",
    help: "限流存储不可用时是否降级为进程内限流（1=是）",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(THROTTLER_FALLBACK_STATS.active ? 1 : 0);
    },
  });

  /** 累计降级请求数：持续增长说明 Redis 限流存储长期不可用 */
  private readonly throttlerFallbackRequests = new Gauge({
    name: "http_throttler_fallback_requests",
    help: "限流降级期间累计处理的请求数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(THROTTLER_FALLBACK_STATS.total);
    },
  });

  /** 进程内兜底计数器条目数：接近上限说明大量一次性来源 */
  private readonly throttlerFallbackEntries = new Gauge({
    name: "http_throttler_fallback_entries",
    help: "进程内限流兜底计数器的条目数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(THROTTLER_FALLBACK_STATS.entries);
    },
  });

  /**
   * 被限流拒绝（429）的请求，按来源路由区分
   *
   * 守卫在拒绝时把匹配到的路由模板（含 `:id` 占位，未匹配为 `unmatched`）
   * 记入共享统计，Redis 正常与进程内兜底两条路径都会计入。不使用原始请求
   * 路径，避免匿名请求制造任意标签放大基数。
   */
  private readonly throttledRequests = new Counter<"route">({
    name: "http_throttled_requests_total",
    help: "被限流拒绝（429）的请求累计数，按来源路由模板划分",
    labelNames: ["route"],
    registers: [this.registry],
    collect(this: Counter<"route">): void {
      this.reset();
      for (const [route, count] of Object.entries(
        THROTTLER_REJECTED_STATS.byRoute,
      )) {
        const value = Number.isFinite(count) && count > 0 ? count : 0;
        if (value > 0) this.inc({ route }, value);
      }
    },
  });

  /**
   * 浏览器 Core Web Vitals 直方图（按页面路由）
   *
   * LCP/INP 前端以毫秒上报，这里换算成秒以符合 Prometheus 命名约定；
   * CLS 无量纲。分桶边界覆盖 CWV 的 good / needs-improvement / poor
   * 分界，便于在 Grafana 直接用 histogram_quantile 观察 P75。
   */
  private readonly webVitalsLcp = new Histogram({
    name: "web_vitals_lcp_seconds",
    help: "浏览器 LCP 最大内容绘制耗时（秒，按页面路由）",
    labelNames: ["route"],
    buckets: [0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 7.5, 10],
    registers: [this.registry],
  });

  private readonly webVitalsInp = new Histogram({
    name: "web_vitals_inp_seconds",
    help: "浏览器 INP 交互到下一次绘制耗时（秒，按页面路由）",
    labelNames: ["route"],
    buckets: [0.05, 0.1, 0.15, 0.2, 0.3, 0.5, 0.75, 1, 2, 5],
    registers: [this.registry],
  });

  private readonly webVitalsCls = new Histogram({
    name: "web_vitals_cls",
    help: "浏览器 CLS 累计布局偏移（无量纲，按页面路由）",
    labelNames: ["route"],
    buckets: [0.01, 0.05, 0.1, 0.15, 0.25, 0.4, 0.6, 1, 2],
    registers: [this.registry],
  });

  /**
   * 操作日志投递指标
   *
   * 拦截器在 server-core，指标在 admin-api；通过共享统计对象读取。
   * 累计字段以 Counter 导出（进程重启后清零，按 counter reset 处理）；
   * pending 是当前积压，保持 Gauge 语义。
   */
  private readonly operationLogWritten = this.createCounter(
    "operation_log_write_success_total",
    "操作日志成功写入在线表的累计条数",
    () => OPERATION_LOG_STATS.written,
  );

  private readonly operationLogRetries = this.createCounter(
    "operation_log_write_retry_total",
    "操作日志写入失败的累计重试次数",
    () => OPERATION_LOG_STATS.retries,
  );

  private readonly operationLogDeadLettered = this.createCounter(
    "operation_log_dead_letter_total",
    "重试耗尽后进入死信表的累计条数",
    () => OPERATION_LOG_STATS.deadLettered,
  );

  private readonly operationLogLost = this.createCounter(
    "operation_log_lost_total",
    "彻底丢失的累计条数（未落盘时队列满丢弃，或落盘失败降级为内存后死信也写入失败）",
    () => OPERATION_LOG_STATS.lost,
  );

  private readonly operationLogPending = new Gauge({
    name: "operation_log_pending",
    help: "当前未完成的日志写入、落盘与重放任务数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.pending);
    },
  });

  /**
   * 登录日志投递指标
   *
   * 写入器在 system-core，指标在 admin-api；通过共享统计对象读取。
   * 登录日志没有死信表，重试耗尽的记录计入 lost。
   */
  private readonly loginLogWritten = this.createCounter(
    "login_log_write_success_total",
    "登录日志成功写入在线表的累计条数",
    () => LOGIN_LOG_STATS.written,
  );

  private readonly loginLogRetries = this.createCounter(
    "login_log_write_retry_total",
    "登录日志写入失败的累计重试次数",
    () => LOGIN_LOG_STATS.retries,
  );

  private readonly loginLogLost = this.createCounter(
    "login_log_lost_total",
    "彻底丢失的登录日志累计条数（队列满丢弃或重试耗尽）",
    () => LOGIN_LOG_STATS.lost,
  );

  private readonly loginLogPending = new Gauge({
    name: "login_log_pending",
    help: "当前未完成的登录日志写入任务数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(LOGIN_LOG_STATS.pending);
    },
  });

  /**
   * RBAC 缓存失效补偿指标
   *
   * 版本号递增失败意味着失效没生效，旧权限/菜单/部门树会存活到 TTL；
   * recovered 是 Redis 恢复后补失效成功的 key 数，abandoned 是重试耗尽的。
   */
  private readonly rbacCacheBumpFailures = this.createCounter(
    "rbac_cache_version_bump_failures_total",
    "RBAC 缓存版本号递增失败的累计次数",
    () => RBAC_CACHE_STATS.bumpFailures,
  );

  private readonly rbacCacheRecovered = this.createCounter(
    "rbac_cache_version_recovered_total",
    "Redis 恢复后补递增成功的 RBAC 缓存版本号数量",
    () => RBAC_CACHE_STATS.recoveredKeys,
  );

  private readonly rbacCacheAbandoned = this.createCounter(
    "rbac_cache_version_abandoned_total",
    "重试耗尽后放弃的 RBAC 缓存版本号数量（旧缓存将自然过期）",
    () => RBAC_CACHE_STATS.abandonedKeys,
  );

  private readonly operationLogSpooled = this.createCounter(
    "operation_log_spooled_total",
    "操作日志写入本地持久化 spool 的累计条数",
    () => OPERATION_LOG_STATS.spooled ?? 0,
  );

  private readonly operationLogSpoolReplayed = this.createCounter(
    "operation_log_spool_replayed_total",
    "进程启动时从本地 spool 重放的累计条数",
    () => OPERATION_LOG_STATS.replayed ?? 0,
  );

  private readonly operationLogSpoolFailure = this.createCounter(
    "operation_log_spool_failure_total",
    "本地 spool 落盘、读取或清理失败的累计次数",
    () => OPERATION_LOG_STATS.spoolFailures ?? 0,
  );

  private readonly operationLogSpoolPending = new Gauge({
    name: "operation_log_spool_pending",
    help: "当前保留在本地 spool 等待投递确认的记录数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.spoolPending);
    },
  });

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redis?: RedisService,
  ) {
    collectDefaultMetrics({ register: this.registry });
    if (this.enabled) {
      // 跨包观测回调：Prometheus 指标只在 admin-api 维护，server-core 不依赖 prom-client
      this.unregisterObservers.push(
        registerPrismaQueryObserver((operation, durationSeconds) => {
          this.dbQueryDuration.observe({ operation }, durationSeconds);
        }),
        registerRedisCommandObserver((command, durationSeconds) => {
          this.redisCommandDuration.observe({ command }, durationSeconds);
        }),
        registerGeoLookupObserver((outcome, durationSeconds) => {
          this.externalDependencyRequests.inc({
            dependency: IP_GEO_DEPENDENCY,
            outcome,
          });
          if (outcome !== "skipped") {
            this.externalDependencyDuration.observe(
              { dependency: IP_GEO_DEPENDENCY, outcome },
              durationSeconds,
            );
          }
        }),
      );
    }
  }

  /** 注销跨包观测器，避免热重载/测试反复创建实例时泄漏回调 */
  onModuleDestroy(): void {
    for (const unregister of this.unregisterObservers.splice(0)) {
      unregister();
    }
  }

  /** 注册读取共享统计快照的 Gauge */
  private createStatGauge(
    name: string,
    help: string,
    read: () => number,
  ): Gauge {
    return new Gauge({
      name,
      help,
      registers: [this.registry],
      collect(this: Gauge): void {
        const value = read();
        this.set(Number.isFinite(value) ? value : 0);
      },
    });
  }

  /**
   * 注册以共享统计/外部快照为数据源的 Counter。
   *
   * 每次抓取时重置为当前累计值：对进程内累计统计等价于自增；对 Redis
   * INFO / 带 TTL 的外部计数，源计数器归零（Redis 重启或 TTL 过期）时
   * 表现为标准 counter reset，rate()/increase() 可以正确处理。
   */
  private createCounter(
    name: string,
    help: string,
    read: () => number,
  ): Counter {
    return new Counter({
      name,
      help,
      registers: [this.registry],
      collect(this: Counter): void {
        const raw = read();
        const value = Number.isFinite(raw) && raw > 0 ? raw : 0;
        this.reset();
        this.inc(value);
      },
    });
  }

  /** 注册按日志域（operation/login）分组的累计 Counter */
  private createDomainCounter(
    name: string,
    help: string,
    read: () => { operation: number; login: number },
  ): Counter<"domain"> {
    return new Counter<"domain">({
      name,
      help,
      labelNames: ["domain"],
      registers: [this.registry],
      collect(this: Counter<"domain">): void {
        const values = read();
        this.reset();
        for (const domain of ["operation", "login"] as const) {
          const raw = values[domain] ?? 0;
          const value = Number.isFinite(raw) && raw > 0 ? raw : 0;
          this.inc({ domain }, value);
        }
      },
    });
  }

  /**
   * 注册读取数据库连接池快照的 Gauge。
   *
   * Gauge 的 collect 支持返回 Promise（prom-client 会 await），
   * 因此采样统一放在 {@link metrics} 里做一次，三个 Gauge 只读缓存。
   */
  private createPoolGauge(
    name: string,
    help: string,
    read: () => number,
  ): Gauge {
    return new Gauge({
      name,
      help,
      registers: [this.registry],
      collect(this: Gauge): void {
        this.set(read());
      },
    });
  }

  /** 注册读取 Redis 快照的 Gauge（与连接池同一模式） */
  private createRedisGauge(
    name: string,
    help: string,
    read: () => number,
  ): Gauge {
    return new Gauge({
      name,
      help,
      registers: [this.registry],
      collect(this: Gauge): void {
        this.set(read());
      },
    });
  }

  /**
   * 刷新连接池快照。
   *
   * 指标端点不能因为数据库不可用而失败：任何异常都被吞掉并保留旧值。
   */
  private async refreshPoolMetrics(): Promise<void> {
    if (!this.prisma) return;
    try {
      const snapshot = await this.prisma.getPoolMetrics();
      if (snapshot) this.poolMetrics = snapshot;
    } catch {
      // 保留上一次采样值
    }
  }

  /**
   * 刷新 Redis 运行指标。
   *
   * 连接未就绪时直接标记不可达，不发命令：ioredis 的离线队列会让
   * INFO 一直挂起到重连，拖慢整个 /metrics 抓取。命令失败同样只
   * 标记不可达并保留旧快照，指标端点不能因 Redis 故障而失败。
   */
  private async refreshRedisMetrics(): Promise<void> {
    if (!this.redis) return;
    try {
      const client = this.redis.getClient();
      if (client.status !== "ready") {
        this.redisReachable = 0;
        return;
      }
      const pingStarted = process.hrtime.bigint();
      const [info, slowlogLength] = await Promise.all([
        this.redis.info(),
        this.redis.slowlogLength(),
        this.redis.ping().then(() => {
          this.redisPingDurationSeconds =
            Number(process.hrtime.bigint() - pingStarted) / 1_000_000_000;
        }),
      ]);
      this.redisSnapshot = buildRedisRuntimeSnapshot(
        parseRedisInfo(info),
        slowlogLength,
      );
      this.redisReachable = 1;
      try {
        const raw = await this.redis.get(LOG_ARCHIVE_CONFLICT_METRIC);
        this.archiveConflictCount = Number(raw ?? 0) || 0;
      } catch {
        // 保留上一次采样值
      }
    } catch {
      this.redisReachable = 0;
    }
  }

  /** 指标端点是否启用 */
  get enabled(): boolean {
    return this.config.METRICS_ENABLED === "true";
  }

  /** 记录一次 HTTP 请求 */
  observe(
    method: string,
    route: string,
    status: number,
    durationSeconds: number,
  ): void {
    if (!this.enabled) return;
    const labels = {
      method,
      route,
      status: String(status),
    };
    this.httpRequests.inc(labels);
    this.httpDuration.observe(labels, durationSeconds);
  }

  /**
   * 记录一条浏览器 Web Vitals 采样
   *
   * 指标端点关闭时直接丢弃（与 HTTP 指标口径一致，不累计不可观测的数据）；
   * 路由与指标名已由 DTO 白名单校验，这里再做数值防御。
   *
   * @param metric - lcp / inp / cls
   * @param route - 白名单页面路由标签
   * @param value - LCP/INP 为毫秒，CLS 无量纲
   * @returns 是否实际记录
   */
  recordWebVital(
    metric: WebVitalMetric,
    route: WebVitalRoute,
    value: number,
  ): boolean {
    if (!this.enabled) return false;
    if (!Number.isFinite(value) || value < 0) return false;
    if (metric === "lcp") {
      this.webVitalsLcp.observe({ route }, value / 1000);
    } else if (metric === "inp") {
      this.webVitalsInp.observe({ route }, value / 1000);
    } else if (metric === "cls") {
      this.webVitalsCls.observe({ route }, value);
    } else {
      return false;
    }
    return true;
  }

  /** 输出 Prometheus 文本格式 */
  async metrics(): Promise<string> {
    await Promise.all([this.refreshPoolMetrics(), this.refreshRedisMetrics()]);
    return this.registry.metrics();
  }

  /** Prometheus Content-Type */
  get contentType(): string {
    return this.registry.contentType;
  }
}

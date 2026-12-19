/**
 * @file Prometheus 指标服务
 *
 * 注册进程默认指标与 HTTP 请求计数/耗时直方图。
 * 仅在 METRICS_ENABLED=true 时通过 /metrics 暴露。
 */

import { Injectable, Optional } from "@nestjs/common";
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
  RedisService,
  THROTTLER_FALLBACK_STATS,
} from "@uniplate/server-core";
import {
  LOG_ARCHIVE_CONFLICT_METRIC,
  LOGIN_LOG_STATS,
  RBAC_CACHE_STATS,
} from "@uniplate/system-core";
import {
  buildRedisRuntimeSnapshot,
  parseRedisInfo,
  type RedisRuntimeSnapshot,
} from "./redis-info";

@Injectable()
export class MetricsService {
  private readonly registry = new Registry();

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

  /**
   * Prisma 连接池指标
   *
   * 在 /metrics 抓取时按需调用 `$metrics` 刷新；读取失败时保留上一次
   * 采样值，避免数据库短暂不可达被误报成「连接池归零」。
   */
  private poolMetrics: PrismaPoolMetrics | null = null;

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

  private readonly redisUp = this.createRedisGauge(
    "redis_up",
    "Redis 是否可读取（1=是）",
    () => this.redisReachable,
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

  private readonly redisRejectedConnections = this.createRedisGauge(
    "redis_rejected_connections_total",
    "Redis 因 maxclients 拒绝的连接累计数",
    () => this.redisSnapshot?.rejectedConnections ?? 0,
  );

  private readonly redisEvictedKeys = this.createRedisGauge(
    "redis_evicted_keys_total",
    "Redis 淘汰的 key 累计数（noeviction 下应恒为 0）",
    () => this.redisSnapshot?.evictedKeys ?? 0,
  );

  private readonly redisErrorReplies = this.createRedisGauge(
    "redis_error_replies_total",
    "Redis 命令错误回复累计数（含 OOM）",
    () => this.redisSnapshot?.errorReplies ?? 0,
  );

  private readonly redisOomErrors = this.createRedisGauge(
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
   * 计数由归档任务写入 Redis（7 天滚动 TTL），抓取时读取；读失败时保留
   * 上一次采样值，避免短暂的 Redis 抖动把冲突数误报成 0。
   */
  private archiveConflictCount = 0;

  private readonly logArchiveConflicts = this.createRedisGauge(
    "log_archive_conflict_total",
    "日志归档冲突累计数（主键相同但内容不同而跳过的行，Redis 计数 7 天滚动）",
    () => this.archiveConflictCount,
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
   * 操作日志投递指标
   *
   * 拦截器在 server-core，指标在 admin-api；通过共享统计对象读取。
   * 这些值进程重启后清零，告警规则应使用 rate()/increase() 而不是绝对值。
   */
  private readonly operationLogWritten = new Gauge({
    name: "operation_log_write_success_total",
    help: "操作日志成功写入在线表的累计条数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.written);
    },
  });

  private readonly operationLogRetries = new Gauge({
    name: "operation_log_write_retry_total",
    help: "操作日志写入失败的累计重试次数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.retries);
    },
  });

  private readonly operationLogDeadLettered = new Gauge({
    name: "operation_log_dead_letter_total",
    help: "重试耗尽后进入死信表的累计条数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.deadLettered);
    },
  });

  private readonly operationLogLost = new Gauge({
    name: "operation_log_lost_total",
    help: "彻底丢失的累计条数（未落盘时队列满丢弃，或落盘失败降级为内存后死信也写入失败）",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.lost);
    },
  });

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
  private readonly loginLogWritten = new Gauge({
    name: "login_log_write_success_total",
    help: "登录日志成功写入在线表的累计条数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(LOGIN_LOG_STATS.written);
    },
  });

  private readonly loginLogRetries = new Gauge({
    name: "login_log_write_retry_total",
    help: "登录日志写入失败的累计重试次数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(LOGIN_LOG_STATS.retries);
    },
  });

  private readonly loginLogLost = new Gauge({
    name: "login_log_lost_total",
    help: "彻底丢失的登录日志累计条数（队列满丢弃或重试耗尽）",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(LOGIN_LOG_STATS.lost);
    },
  });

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
  private readonly rbacCacheBumpFailures = new Gauge({
    name: "rbac_cache_version_bump_failures_total",
    help: "RBAC 缓存版本号递增失败的累计次数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(RBAC_CACHE_STATS.bumpFailures);
    },
  });

  private readonly rbacCacheRecovered = new Gauge({
    name: "rbac_cache_version_recovered_total",
    help: "Redis 恢复后补递增成功的 RBAC 缓存版本号数量",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(RBAC_CACHE_STATS.recoveredKeys);
    },
  });

  private readonly rbacCacheAbandoned = new Gauge({
    name: "rbac_cache_version_abandoned_total",
    help: "重试耗尽后放弃的 RBAC 缓存版本号数量（旧缓存将自然过期）",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(RBAC_CACHE_STATS.abandonedKeys);
    },
  });

  private readonly operationLogSpooled = new Gauge({
    name: "operation_log_spooled_total",
    help: "操作日志写入本地持久化 spool 的累计条数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.spooled);
    },
  });

  private readonly operationLogSpoolReplayed = new Gauge({
    name: "operation_log_spool_replayed_total",
    help: "进程启动时从本地 spool 重放的累计条数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.replayed);
    },
  });

  private readonly operationLogSpoolFailure = new Gauge({
    name: "operation_log_spool_failure_total",
    help: "本地 spool 落盘、读取或清理失败的累计次数",
    registers: [this.registry],
    collect(this: Gauge): void {
      this.set(OPERATION_LOG_STATS.spoolFailures);
    },
  });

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
      const [info, slowlogLength] = await Promise.all([
        this.redis.info(),
        this.redis.slowlogLength(),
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

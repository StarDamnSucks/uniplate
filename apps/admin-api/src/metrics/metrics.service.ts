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
  THROTTLER_FALLBACK_STATS,
} from "@uniplate/server-core";
import { LOGIN_LOG_STATS } from "@uniplate/system-core";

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

  constructor(@Optional() private readonly prisma?: PrismaService) {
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
    await this.refreshPoolMetrics();
    return this.registry.metrics();
  }

  /** Prometheus Content-Type */
  get contentType(): string {
    return this.registry.contentType;
  }
}

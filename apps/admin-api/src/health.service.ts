/**
 * @file 健康检查服务
 *
 * 集中处理依赖探测、成功结果缓存与故障日志节流，控制器只负责 HTTP 语义：
 * - liveness 只看进程，不访问任何外部依赖；
 * - readiness 探测数据库与 Redis，失败时由控制器返回 503。
 *
 * 成功结果缓存 1 秒：容器/LB 高频探测时避免把数据库连接池当成放大器。
 * 失败结果不缓存，保证依赖恢复后能立即反映。
 */

import { Injectable, Logger } from "@nestjs/common";
import { PrismaService, RedisService } from "@uniplate/server-core";

/** 单个依赖的探测结果 */
export type DependencyStatus = "connected" | "disconnected";

/** readiness 检查结果 */
export interface ReadinessResult {
  /** 是否全部依赖可用 */
  ready: boolean;
  /** 各依赖状态 */
  checks: { database: DependencyStatus; redis: DependencyStatus };
  /** 不可用的组件名 */
  failed: Array<keyof ReadinessResult["checks"]>;
}

/** 健康检查服务 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger(HealthService.name);

  /** 成功结果缓存时长（毫秒） */
  private static readonly CACHE_TTL_MS = 1000;

  /** 失败日志最小间隔（毫秒）：故障期间避免每次探测都刷一条 */
  private static readonly FAILURE_LOG_INTERVAL_MS = 60_000;

  /** 最近一次成功检查结果 */
  private lastCheck: {
    at: number;
    checks: ReadinessResult["checks"];
  } | null = null;

  /** 上次记录失败日志的时间；初值保证首次失败一定记录 */
  private lastFailureLogAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * 检查数据库与 Redis 是否就绪
   *
   * @returns 各依赖状态与失败组件；全部可用时 ready=true
   */
  async checkReadiness(): Promise<ReadinessResult> {
    const now = Date.now();
    if (
      this.lastCheck &&
      now - this.lastCheck.at < HealthService.CACHE_TTL_MS
    ) {
      return { ready: true, checks: { ...this.lastCheck.checks }, failed: [] };
    }

    const checks: ReadinessResult["checks"] = {
      database: "connected",
      redis: "connected",
    };

    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      checks.database = "disconnected";
    }

    try {
      await this.redis.getClient().ping();
    } catch {
      checks.redis = "disconnected";
    }

    const failed = (
      Object.keys(checks) as Array<keyof ReadinessResult["checks"]>
    ).filter((component) => checks[component] !== "connected");

    if (failed.length > 0) {
      // 失败不缓存：依赖恢复后下一次探测立即返回 ready
      this.lastCheck = null;
      this.logFailure(failed, now);
      return { ready: false, checks, failed };
    }

    this.lastCheck = { at: now, checks };
    return { ready: true, checks, failed: [] };
  }

  /**
   * 记录故障日志，60 秒内只记一次
   *
   * @param failed - 不可用的组件名
   * @param now - 当前时间戳
   */
  private logFailure(failed: string[], now: number): void {
    if (
      now - this.lastFailureLogAt <
      HealthService.FAILURE_LOG_INTERVAL_MS
    ) {
      return;
    }
    this.lastFailureLogAt = now;
    this.logger.warn(`健康检查失败: ${failed.join(", ")} 不可用`);
  }
}

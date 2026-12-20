/**
 * @file 健康检查服务
 *
 * 集中处理依赖探测、结果缓存、关闭期状态与故障日志节流，控制器只负责 HTTP 语义：
 * - liveness 只看进程，不访问任何外部依赖；
 * - readiness 并行探测数据库与 Redis，每个依赖独立 1.5 秒超时；
 * - 成功结果缓存 1 秒、失败结果短缓存 5 秒，避免故障期间探测放大连接压力；
 * - 进入优雅关闭后 readiness 立即返回未就绪且不再探测依赖，liveness 不受影响。
 */

import { BeforeApplicationShutdown, Injectable, Logger } from "@nestjs/common";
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
  /** 实例是否正在优雅关闭（此时不探测依赖，直接判为未就绪） */
  draining: boolean;
}

/** 最近一次 readiness 结果及其缓存时间 */
interface CachedReadiness {
  /** 探测完成时间戳（毫秒） */
  at: number;
  /** 探测结果 */
  result: ReadinessResult;
}

/** 健康检查服务 */
@Injectable()
export class HealthService implements BeforeApplicationShutdown {
  private readonly logger = new Logger(HealthService.name);

  /** 成功结果缓存时长（毫秒） */
  private static readonly SUCCESS_CACHE_TTL_MS = 1000;

  /** 失败结果短缓存时长（毫秒）：故障期避免每次探测都占用连接池 */
  private static readonly FAILURE_CACHE_TTL_MS = 5000;

  /** 单个依赖探测超时（毫秒）：远小于健康检查 HTTP 超时 */
  private static readonly CHECK_TIMEOUT_MS = 1500;

  /** 失败日志最小间隔（毫秒）：故障期间避免每次探测都刷一条 */
  private static readonly FAILURE_LOG_INTERVAL_MS = 60_000;

  /** 最近一次检查结果（成功或失败） */
  private lastResult: CachedReadiness | null = null;

  /** 是否已进入优雅关闭 */
  private shuttingDown = false;

  /** 上次记录失败日志的时间；初值保证首次失败一定记录 */
  private lastFailureLogAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * 优雅关闭开始时立即标记实例不可就绪
   *
   * 该钩子在 Nest 关闭 HTTP server 之前执行：关闭窗口内 readiness
   * 返回 503、liveness 仍返回 200，让负载均衡器尽快摘除该实例而不重启它。
   */
  beforeApplicationShutdown(_signal?: string): void {
    this.shuttingDown = true;
  }

  /**
   * 检查数据库与 Redis 是否就绪
   *
   * 数据库与 Redis 并行探测，每个依赖独立超时；成功结果缓存 1 秒，
   * 失败结果短缓存 5 秒。优雅关闭开始后直接返回未就绪且不访问依赖。
   *
   * @returns 各依赖状态、失败组件与是否处于关闭期
   */
  async checkReadiness(): Promise<ReadinessResult> {
    if (this.shuttingDown) {
      return this.createDrainingResult();
    }

    const cached = this.getCachedResult(Date.now());
    if (cached) {
      return cached;
    }

    const [databaseOk, redisOk] = await Promise.all([
      this.probe(() => this.prisma.$queryRaw`SELECT 1`),
      this.probe(() => this.redis.getClient().ping()),
    ]);

    // 探测期间可能收到关闭信号：此时不再写入缓存，直接按关闭期返回
    if (this.shuttingDown) {
      return this.createDrainingResult();
    }

    const checks: ReadinessResult["checks"] = {
      database: databaseOk ? "connected" : "disconnected",
      redis: redisOk ? "connected" : "disconnected",
    };
    const failed = (
      Object.keys(checks) as Array<keyof ReadinessResult["checks"]>
    ).filter((component) => checks[component] !== "connected");
    const ready = failed.length === 0;
    const result: ReadinessResult = {
      ready,
      checks,
      failed,
      draining: false,
    };
    const completedAt = Date.now();

    this.lastResult = { at: completedAt, result };
    if (!ready) {
      this.logFailure(failed, completedAt);
    }
    return this.cloneResult(result);
  }

  /**
   * 读取未过期的缓存结果
   *
   * @param now - 当前时间戳
   * @returns 命中缓存时返回副本，过期或不存在时返回 null
   */
  private getCachedResult(now: number): ReadinessResult | null {
    if (!this.lastResult) {
      return null;
    }
    const { at, result } = this.lastResult;
    const ttl = result.ready
      ? HealthService.SUCCESS_CACHE_TTL_MS
      : HealthService.FAILURE_CACHE_TTL_MS;
    if (now - at >= ttl) {
      return null;
    }
    return this.cloneResult(result);
  }

  /**
   * 单次依赖探测，超过 CHECK_TIMEOUT_MS 未返回即判失败
   *
   * @param operation - 返回 Promise 的探测动作
   * @returns 在超时内成功返回 true，异常或超时返回 false
   */
  private async probe(operation: () => Promise<unknown>): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const probePromise = operation();
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("健康检查超时")),
          HealthService.CHECK_TIMEOUT_MS,
        );
      });
      await Promise.race([probePromise, timeoutPromise]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  /**
   * 构造优雅关闭期的未就绪结果
   *
   * 不访问依赖，checks 沿用最近一次探测结果（没有则视为 connected）；
   * 真正决定状态的是 draining=true 与 ready=false。
   */
  private createDrainingResult(): ReadinessResult {
    const last = this.lastResult?.result;
    return {
      ready: false,
      checks: last
        ? { ...last.checks }
        : { database: "connected", redis: "connected" },
      failed: last ? [...last.failed] : [],
      draining: true,
    };
  }

  /**
   * 复制结果，避免调用方修改内部缓存对象
   */
  private cloneResult(result: ReadinessResult): ReadinessResult {
    return {
      ready: result.ready,
      checks: { ...result.checks },
      failed: [...result.failed],
      draining: result.draining,
    };
  }

  /**
   * 记录故障日志，60 秒内只记一次
   *
   * @param failed - 不可用的组件名
   * @param now - 当前时间戳
   */
  private logFailure(failed: string[], now: number): void {
    if (now - this.lastFailureLogAt < HealthService.FAILURE_LOG_INTERVAL_MS) {
      return;
    }
    this.lastFailureLogAt = now;
    this.logger.warn(`健康检查失败: ${failed.join(", ")} 不可用`);
  }
}

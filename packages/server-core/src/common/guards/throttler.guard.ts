/**
 * @file 环境感知限流守卫
 *
 * 通过环境变量 `THROTTLE_ENABLED` 控制：
 * - `true`（或未设置，默认） → 所有限流生效
 * - `false`                  → 跳过所有限流（用于 E2E 测试和本地调试）
 *
 * 限流存储（Redis）不可用时不会整体 fail-open，而是降级为进程内计数：
 * 多实例部署下各实例独立计数，实际阈值约为 `limit × 实例数`，
 * 远弱于 Redis 全局计数，但保留了认证接口的基本爆破防护。
 * 降级状态通过 {@link THROTTLER_FALLBACK_STATS} 暴露给指标系统。
 */
import { Injectable, ExecutionContext } from "@nestjs/common";
import {
  ThrottlerException,
  ThrottlerGuard,
  type ThrottlerRequest,
} from "@nestjs/throttler";

/** 进程内计数窗口条目上限，避免 Redis 长时间不可用时无限增长 */
const FALLBACK_MAX_ENTRIES = 10_000;

/** 兜底计数器的清理间隔（每 N 次插入全量遍历一次，摊销 O(n) 成本） */
const FALLBACK_PRUNE_INTERVAL = 256;

interface FallbackCounter {
  /** 当前窗口内已计数次数 */
  hits: number;
  /** 窗口过期时间戳（毫秒） */
  resetAt: number;
}

/** 进程内限流降级的可观测状态 */
export interface ThrottlerFallbackStats {
  /** 最近一次限流请求是否走了兜底路径 */
  active: boolean;
  /** 累计降级请求数（进程重启后清零） */
  total: number;
  /** 最近一次降级时间戳（毫秒），0 表示从未降级 */
  lastFallbackAt: number;
  /** 当前进程内兜底计数器的条目数 */
  entries: number;
}

/**
 * 全局共享的降级统计
 *
 * 守卫按模块实例化，指标服务在另一个包里读取，因此用模块级对象共享。
 */
export const THROTTLER_FALLBACK_STATS: ThrottlerFallbackStats = {
  active: false,
  total: 0,
  lastFallbackAt: 0,
  entries: 0,
};

@Injectable()
export class DevSkipThrottlerGuard extends ThrottlerGuard {
  /**
   * Redis 不可用时的进程内兜底计数器。
   *
   * 限流存储故障不能整体 fail-open：登录/刷新等认证接口在最脆弱的时刻
   * 反而最需要限速。这里按「路由 + 客户端」在单进程内继续计数，
   * 多实例部署时各实例独立计数，量级仍远小于不限速。
   */
  private readonly fallbackCounters = new Map<string, FallbackCounter>();
  /** 兜底计数器累计插入次数，用于摊薄全量清理开销 */
  private fallbackInsertions = 0;
  /** 上次记录降级日志的时间（每窗口只记一条，避免 Redis 故障时刷屏） */
  private lastFallbackLogAt = 0;
  /** 降级日志的最小间隔 */
  private static readonly FALLBACK_LOG_INTERVAL_MS = 60_000;

  /**
   * 限流存储（Redis）故障时降级为进程内限流，避免全站接口 500，
   * 同时保留认证类接口的基本爆破防护。
   * 真正的限流拦截异常仍会正常抛出。
   */
  protected override async handleRequest(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    try {
      const allowed = await super.handleRequest(requestProps);
      // Redis 已恢复：清除降级标志（累计计数保留，便于排查历史故障）
      THROTTLER_FALLBACK_STATS.active = false;
      return allowed;
    } catch (error) {
      if (error instanceof ThrottlerException) throw error;
      const now = Date.now();
      THROTTLER_FALLBACK_STATS.active = true;
      THROTTLER_FALLBACK_STATS.total += 1;
      THROTTLER_FALLBACK_STATS.lastFallbackAt = now;
      if (
        now - this.lastFallbackLogAt >=
        DevSkipThrottlerGuard.FALLBACK_LOG_INTERVAL_MS
      ) {
        this.lastFallbackLogAt = now;
        this.logger.error(
          `限流存储不可用，降级为进程内限流: ${(error as Error).message}`,
        );
      }
      try {
        return await this.consumeFallbackQuota(requestProps);
      } finally {
        THROTTLER_FALLBACK_STATS.entries = this.fallbackCounters.size;
      }
    }
  }

  /** 在进程内消费一次配额，超限时抛出 429 */
  private async consumeFallbackQuota(
    requestProps: ThrottlerRequest,
  ): Promise<boolean> {
    const { context, limit, ttl, throttler, getTracker } = requestProps;
    const { req } = this.getRequestResponse(context);
    let tracker: string;
    try {
      tracker = await getTracker(req, context);
    } catch {
      tracker = String(req["ip"] ?? "unknown");
    }

    const key = `${throttler.name}:${context.getClass().name}.${context.getHandler().name}:${tracker}`;
    const now = Date.now();
    const existing = this.fallbackCounters.get(key);

    if (!existing || existing.resetAt <= now) {
      // Map 按插入顺序迭代：重新插入即把该键移到「最近使用」位置，
      // 淘汰时删除最久未使用的条目。此前只按首次插入顺序淘汰，
      // 攻击者可用大量新 tracker 把自身计数挤出表、重置配额。
      if (existing) this.fallbackCounters.delete(key);
      this.fallbackCounters.set(key, { hits: 1, resetAt: now + ttl });
      this.maybePruneFallbackCounters(now);
      return true;
    }

    // 命中即刷新 LRU 位置
    this.fallbackCounters.delete(key);
    this.fallbackCounters.set(key, existing);
    existing.hits += 1;
    if (existing.hits > limit) {
      throw new ThrottlerException();
    }
    return true;
  }

  /**
   * 定期清理过期条目，并在超出上限时淘汰。
   *
   * 淘汰优先删除「只出现过一次」的噪声条目（大量一次性来源 IP），
   * 只有仍然超限时才按 LRU 继续淘汰 —— 否则攻击者可以靠刷大量新
   * tracker 把自己已打满配额的计数挤出表，从而在 Redis 故障期间重置配额。
   *
   * 每 N 次插入才全量遍历一次，避免高并发下每次新建键都 O(n) 扫描。
   */
  private maybePruneFallbackCounters(now: number): void {
    this.fallbackInsertions += 1;
    const overLimit = this.fallbackCounters.size > FALLBACK_MAX_ENTRIES;
    if (this.fallbackInsertions % FALLBACK_PRUNE_INTERVAL !== 0 && !overLimit) {
      return;
    }

    for (const [key, counter] of this.fallbackCounters) {
      if (counter.resetAt <= now) this.fallbackCounters.delete(key);
    }
    if (this.fallbackCounters.size <= FALLBACK_MAX_ENTRIES) return;

    // 第一轮：清掉一次性噪声
    for (const [key, counter] of this.fallbackCounters) {
      if (this.fallbackCounters.size <= FALLBACK_MAX_ENTRIES) return;
      if (counter.hits <= 1) this.fallbackCounters.delete(key);
    }
    // 第二轮：仍超限才按 LRU 淘汰
    while (this.fallbackCounters.size > FALLBACK_MAX_ENTRIES) {
      const oldestKey = this.fallbackCounters.keys().next().value;
      if (oldestKey === undefined) break;
      this.fallbackCounters.delete(oldestKey);
    }
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const throttleEnabled = process.env["THROTTLE_ENABLED"] ?? "true";

    // H11: 生产环境禁止通过环境变量禁用限流
    if (throttleEnabled === "false") {
      if (process.env["NODE_ENV"] === "production") {
        this.logger.warn("THROTTLE_ENABLED=false 在生产环境中被忽略");
        return super.canActivate(context);
      }
      return true;
    }

    return super.canActivate(context);
  }
}

/**
 * @file 轻量熔断器
 *
 * 用于外部依赖的快速失败：连续失败达到阈值后打开，冷却期内直接拒绝请求；
 * 冷却结束后进入半开，只放行一个探测请求，探测成功恢复关闭、失败立即重新打开。
 *
 * 状态只保存在进程内，不跨实例共享：多副本各自熔断，避免为此引入分布式状态。
 */

/** 熔断状态 */
export type CircuitState = "closed" | "open" | "half-open";

/** 熔断器配置 */
export interface CircuitBreakerOptions {
  /** 连续失败多少次后打开（默认 5，非法值回退默认） */
  failureThreshold?: number;
  /** 打开后等待多久允许一次探测，毫秒（默认 30000，0 表示立即探测） */
  cooldownMs?: number;
  /** 时钟（毫秒），测试可注入 */
  now?: () => number;
}

/** 默认连续失败阈值 */
export const DEFAULT_CIRCUIT_FAILURE_THRESHOLD = 5;

/** 默认冷却时间（毫秒） */
export const DEFAULT_CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * 归一化正整数配置
 *
 * @param value - 原始值
 * @param fallback - 非法时回退值
 * @param allowZero - 是否允许 0
 * @returns 归一化后的整数
 */
function normalize(
  value: number | undefined,
  fallback: number,
  allowZero: boolean,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  const minimum = allowZero ? 0 : 1;
  if (value < minimum) return fallback;
  return Math.floor(value);
}

/**
 * 进程内熔断器
 *
 * 调用方在发起请求前 {@link tryAcquire}，请求结束后必须调用
 * {@link recordSuccess} 或 {@link recordFailure}，否则半开探测位不会被释放。
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;

  private readonly cooldownMs: number;

  private readonly now: () => number;

  private state: CircuitState = "closed";

  /** 连续失败次数（成功或熔断打开后按规则清零/封顶） */
  private failures = 0;

  /** 打开时刻（毫秒时间戳） */
  private openedAt = 0;

  /** 半开状态下是否已有探测请求在途 */
  private probeInFlight = false;

  constructor(options: CircuitBreakerOptions = {}) {
    this.failureThreshold = normalize(
      options.failureThreshold,
      DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
      false,
    );
    this.cooldownMs = normalize(
      options.cooldownMs,
      DEFAULT_CIRCUIT_COOLDOWN_MS,
      true,
    );
    this.now = options.now ?? Date.now;
  }

  /** 当前状态（读取时会把冷却结束的 open 推进为 half-open） */
  get currentState(): CircuitState {
    this.refresh();
    return this.state;
  }

  /** 当前连续失败次数（指标/排查用） */
  get failureCount(): number {
    return this.failures;
  }

  /**
   * 尝试获取一次请求许可
   *
   * @returns closed 恒为 true；open 为 false；half-open 只放行一个探测
   */
  tryAcquire(): boolean {
    this.refresh();
    if (this.state === "closed") return true;
    if (this.state === "open") return false;
    if (this.probeInFlight) return false;
    this.probeInFlight = true;
    return true;
  }

  /**
   * 记录一次成功
   *
   * 打开期间到达的旧请求结果不改变状态，避免熔断刚打开就被在途成功请求复位；
   * 半开探测成功则恢复关闭。
   */
  recordSuccess(): void {
    if (this.state === "open") return;
    this.state = "closed";
    this.failures = 0;
    this.openedAt = 0;
    this.probeInFlight = false;
  }

  /** 记录一次失败；达到阈值或半开探测失败时打开熔断 */
  recordFailure(): void {
    if (this.state === "open") return;
    if (this.state === "half-open") {
      this.trip();
      return;
    }
    this.failures += 1;
    if (this.failures >= this.failureThreshold) this.trip();
  }

  /** 重置为初始状态（配置热更新或测试清理） */
  reset(): void {
    this.state = "closed";
    this.failures = 0;
    this.openedAt = 0;
    this.probeInFlight = false;
  }

  /** 打开熔断并记录时刻 */
  private trip(): void {
    this.state = "open";
    this.openedAt = this.now();
    this.probeInFlight = false;
  }

  /** 冷却结束后由 open 进入 half-open */
  private refresh(): void {
    if (
      this.state === "open" &&
      this.now() - this.openedAt >= this.cooldownMs
    ) {
      this.state = "half-open";
      this.probeInFlight = false;
    }
  }
}

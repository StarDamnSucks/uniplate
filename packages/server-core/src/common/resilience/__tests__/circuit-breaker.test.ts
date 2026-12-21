/**
 * @file 熔断器测试
 */
import { describe, expect, it } from "vitest";
import {
  CircuitBreaker,
  DEFAULT_CIRCUIT_COOLDOWN_MS,
  DEFAULT_CIRCUIT_FAILURE_THRESHOLD,
} from "../circuit-breaker";

/** 可控时钟 */
function createClock(start = 1_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("CircuitBreaker", () => {
  it("默认关闭并放行请求", () => {
    const breaker = new CircuitBreaker();
    expect(breaker.currentState).toBe("closed");
    expect(breaker.tryAcquire()).toBe(true);
    expect(breaker.failureCount).toBe(0);
  });

  it("连续失败达到阈值后打开并拒绝请求", () => {
    const clock = createClock();
    const breaker = new CircuitBreaker({
      failureThreshold: 3,
      cooldownMs: 10_000,
      now: clock.now,
    });

    breaker.recordFailure();
    breaker.recordFailure();
    expect(breaker.currentState).toBe("closed");

    breaker.recordFailure();
    expect(breaker.currentState).toBe("open");
    expect(breaker.tryAcquire()).toBe(false);
  });

  it("成功会清零连续失败计数", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 3 });

    breaker.recordFailure();
    breaker.recordFailure();
    breaker.recordSuccess();
    breaker.recordFailure();
    breaker.recordFailure();

    expect(breaker.currentState).toBe("closed");
    expect(breaker.failureCount).toBe(2);
  });

  it("冷却结束后进入半开，只放行一个探测", () => {
    const clock = createClock();
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 5_000,
      now: clock.now,
    });
    breaker.recordFailure();
    expect(breaker.tryAcquire()).toBe(false);

    clock.advance(5_000);
    expect(breaker.currentState).toBe("half-open");
    expect(breaker.tryAcquire()).toBe(true);
    // 探测在途期间不再放行第二个请求
    expect(breaker.tryAcquire()).toBe(false);
  });

  it("半开探测成功后恢复关闭", () => {
    const clock = createClock();
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 1_000,
      now: clock.now,
    });
    breaker.recordFailure();
    clock.advance(1_000);

    expect(breaker.tryAcquire()).toBe(true);
    breaker.recordSuccess();

    expect(breaker.currentState).toBe("closed");
    expect(breaker.failureCount).toBe(0);
    expect(breaker.tryAcquire()).toBe(true);
  });

  it("半开探测失败立即重新打开并重新计时", () => {
    const clock = createClock();
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 1_000,
      now: clock.now,
    });
    breaker.recordFailure();
    breaker.recordFailure();
    clock.advance(1_000);
    expect(breaker.tryAcquire()).toBe(true);

    breaker.recordFailure();

    expect(breaker.currentState).toBe("open");
    expect(breaker.tryAcquire()).toBe(false);
    clock.advance(999);
    expect(breaker.tryAcquire()).toBe(false);
    clock.advance(1);
    expect(breaker.tryAcquire()).toBe(true);
  });

  it("打开期间的旧请求成功不会提前复位熔断", () => {
    const clock = createClock();
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 10_000,
      now: clock.now,
    });
    breaker.recordFailure();

    breaker.recordSuccess();

    expect(breaker.currentState).toBe("open");
  });

  it("非法配置回退默认值", () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 0,
      cooldownMs: -1,
    });
    for (let index = 0; index < DEFAULT_CIRCUIT_FAILURE_THRESHOLD - 1; index++) {
      breaker.recordFailure();
      expect(breaker.currentState).toBe("closed");
    }
    breaker.recordFailure();
    expect(breaker.currentState).toBe("open");
    expect(DEFAULT_CIRCUIT_COOLDOWN_MS).toBeGreaterThan(0);
  });

  it("reset 清空计数与状态", () => {
    const breaker = new CircuitBreaker({ failureThreshold: 1 });
    breaker.recordFailure();
    expect(breaker.currentState).toBe("open");

    breaker.reset();

    expect(breaker.currentState).toBe("closed");
    expect(breaker.failureCount).toBe(0);
  });
});

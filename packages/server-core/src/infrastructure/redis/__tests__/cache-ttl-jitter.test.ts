import {
  CACHE_TTL,
  CACHE_TTL_JITTER_RATIO,
  withTtlJitter,
} from "../redis.constants";
import { CACHE_VERSION_TTL } from "@uniplate/contracts/server";

describe("withTtlJitter", () => {
  it("随机源为 0.5 时保持原 TTL", () => {
    expect(withTtlJitter(300, () => 0.5)).toBe(300);
  });

  it("应按 ±10% 抖动", () => {
    expect(withTtlJitter(300, () => 0)).toBe(270);
    expect(withTtlJitter(300, () => 1)).toBe(330);
    expect(CACHE_TTL_JITTER_RATIO).toBe(0.1);
  });

  it("抖动后仍保留最小 1 秒，避免非正 TTL", () => {
    expect(withTtlJitter(1, () => 0)).toBe(1);
  });

  it("未定义或非正数 TTL 原样返回", () => {
    expect(withTtlJitter(undefined)).toBeUndefined();
    expect(withTtlJitter(0, () => 0)).toBe(0);
    expect(withTtlJitter(-5, () => 0)).toBe(-5);
  });

  it("所有缓存 TTL 抖动上限都应小于版本号 TTL", () => {
    for (const ttl of Object.values(CACHE_TTL)) {
      const max = Math.round(ttl * (1 + CACHE_TTL_JITTER_RATIO));
      expect(max).toBeLessThan(CACHE_VERSION_TTL);
    }
  });
});

/**
 * @file 限流存储命名空间测试
 *
 * 只验证包装层给 key 加前缀并原样转发参数；上游的窗口、阻塞与 Lua 脚本
 * 由 `@nest-lab/throttler-storage-redis` 自己维护，不在这里重复断言。
 */
import { describe, expect, it, vi } from "vitest";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { REDIS_KEYS } from "@uniplate/contracts";
import { NamespacedThrottlerStorage } from "../namespaced-throttler-storage";

describe("NamespacedThrottlerStorage", () => {
  it("给限流 key 加项目命名空间并转发其余参数", async () => {
    const increment = vi.fn().mockResolvedValue({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    const storage = new NamespacedThrottlerStorage({
      increment,
    } as unknown as ThrottlerStorage);

    await storage.increment("1.2.3.4", 60000, 100, 0, "default");

    expect(increment).toHaveBeenCalledWith(
      `${REDIS_KEYS.THROTTLE}1.2.3.4`,
      60000,
      100,
      0,
      "default",
    );
  });
});

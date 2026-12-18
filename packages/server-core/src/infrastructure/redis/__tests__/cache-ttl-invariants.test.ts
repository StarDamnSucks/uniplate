/**
 * @file 缓存 TTL 不变量
 *
 * 版本号 key 用来让旧缓存整体失效：如果它的 TTL 短于业务缓存，
 * 版本号先过期会让旧数据「复活」，且不会有任何测试变红。
 */
import { describe, expect, it } from "vitest";
import { CACHE_VERSION_TTL } from "@uniplate/contracts/server";

import { CACHE_TTL } from "../redis.constants";

describe("缓存 TTL 不变量", () => {
  it("版本号 key 的 TTL 必须长于所有业务缓存 TTL", () => {
    for (const [name, ttl] of Object.entries(CACHE_TTL)) {
      expect(CACHE_VERSION_TTL, name).toBeGreaterThan(ttl);
    }
  });
});

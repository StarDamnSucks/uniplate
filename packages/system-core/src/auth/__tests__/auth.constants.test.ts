/**
 * @file 认证 TTL 不变量
 *
 * 这些常量分散在认证流程各处，靠约定耦合；一旦有人单方面改短，
 * 不会让任何业务测试变红，只会让黑名单/会话边界静默失效。
 */
import { describe, expect, it } from "vitest";
import { CACHE_TTL } from "@uniplate/server-core";

import {
  ACCESS_TOKEN_EXPIRES_IN,
  ACCESS_TOKEN_TTL,
  BCRYPT_SALT_ROUNDS,
  REFRESH_TOKEN_TTL,
  SESSION_ABSOLUTE_TTL,
} from "../auth.constants";

describe("认证 TTL 不变量", () => {
  it("JWT 有效期表达式与秒数常量一致", () => {
    const match = /^(\d+)m$/.exec(ACCESS_TOKEN_EXPIRES_IN);

    expect(match).not.toBeNull();
    expect(Number(match![1]) * 60).toBe(ACCESS_TOKEN_TTL);
  });

  it("黑名单兜底 TTL 不短于 Access Token 有效期", () => {
    // 兜底只在无法解析 exp 时生效，但仍应覆盖一个完整的 Token 生命周期
    expect(CACHE_TTL.TOKEN_BLACKLIST).toBeGreaterThanOrEqual(ACCESS_TOKEN_TTL);
  });

  it("会话绝对有效期不短于 Refresh Token 有效期", () => {
    expect(SESSION_ABSOLUTE_TTL).toBeGreaterThanOrEqual(REFRESH_TOKEN_TTL);
  });

  it("bcrypt 成本因子不低于 12，避免离线爆破成本过低", () => {
    expect(BCRYPT_SALT_ROUNDS).toBeGreaterThanOrEqual(12);
  });
});

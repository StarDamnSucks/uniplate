/**
 * @file Token 黑名单服务单元测试
 */

import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthTokenBlacklistService } from "../auth-token-blacklist.service";

function createRedis() {
  return { set: vi.fn().mockResolvedValue("OK") };
}

function createService(decode: (token: string) => unknown) {
  const jwt = { decode: vi.fn(decode) };
  const redis = createRedis();
  const service = new AuthTokenBlacklistService(jwt as never, redis as never);
  return { service, jwt, redis };
}

describe("AuthTokenBlacklistService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("应只存 SHA-256 哈希并以 Token 剩余有效期作为 TTL", async () => {
    const exp = Math.floor(Date.now() / 1000) + 300;
    const { service, redis } = createService(() => ({ exp }));

    await service.blacklistAccessToken("raw-token");

    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:blacklist:[0-9a-f]{64}$/),
      "1",
      expect.any(Number),
    );
    const ttl = redis.set.mock.calls[0][2] as number;
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(300);
  });

  it("已过期或无法解析的 Token 不应写入黑名单", async () => {
    const expired = createService(() => ({
      exp: Math.floor(Date.now() / 1000) - 10,
    }));
    await expired.service.blacklistAccessToken("expired");
    expect(expired.redis.set).not.toHaveBeenCalled();

    const invalid = createService(() => null);
    await invalid.service.blacklistAccessToken("invalid");
    expect(invalid.redis.set).not.toHaveBeenCalled();
  });

  it("Redis 写入失败应告警但不抛出", async () => {
    const error = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const { service, redis } = createService(() => ({
      exp: Math.floor(Date.now() / 1000) + 300,
    }));
    redis.set.mockRejectedValue(new Error("redis down"));

    await expect(
      service.blacklistAccessToken("raw-token"),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      "Token 黑名单写入失败",
      "redis down",
    );
  });

  it("hashToken 应对相同输入稳定且不包含原文", () => {
    const { service } = createService(() => null);
    const first = service.hashToken("raw-token");
    const second = service.hashToken("raw-token");

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain("raw-token");
  });
});

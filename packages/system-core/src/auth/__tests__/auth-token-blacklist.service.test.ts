/**
 * @file Token 黑名单服务单元测试
 */

import { Logger } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { CACHE_TTL } from "@uniplate/server-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthTokenBlacklistService } from "../auth-token-blacklist.service";
import { JWT_ALGORITHM, JWT_AUDIENCE, JWT_ISSUER } from "../jwt-config";

function createRedis() {
  return {
    set: vi.fn().mockResolvedValue("OK"),
    get: vi.fn().mockResolvedValue(null),
  };
}

function createService(verify: (token: string) => unknown) {
  const jwt = { verify: vi.fn(verify) };
  const redis = createRedis();
  const service = new AuthTokenBlacklistService(jwt as never, redis as never);
  return { service, jwt, redis };
}

describe("AuthTokenBlacklistService", () => {
  const NOW = 1_700_000_000;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("应只存 SHA-256 哈希并以 Token 剩余有效期作为 TTL（精确、无抖动）", async () => {
    const { service, jwt, redis } = createService(() => ({ exp: NOW + 300 }));

    await service.blacklistAccessToken("raw-token");

    // 必须走验签（带 ignoreExpiration），不能只 decode 信任伪造的 exp
    expect(jwt.verify).toHaveBeenCalledWith("raw-token", {
      ignoreExpiration: true,
    });
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:blacklist:[0-9a-f]{64}$/),
      "1",
      300,
    );
  });

  it("Token 剩余寿命超过兜底上限时不应截断 TTL", async () => {
    // 黑名单必须覆盖 Token 仍可被验证的全部时间：一旦调大 Access Token 有效期，
    // 按 CACHE_TTL.TOKEN_BLACKLIST 截断会让登出的 Token 提前恢复可用。
    const remaining = CACHE_TTL.TOKEN_BLACKLIST + 3600;
    const { service, redis } = createService(() => ({ exp: NOW + remaining }));

    await service.blacklistAccessToken("raw-token");

    expect(redis.set.mock.calls[0]?.[2]).toBe(remaining);
  });

  it("无法解析 exp 时使用兜底 TTL", async () => {
    const { service, redis } = createService(() => ({}));

    await service.blacklistAccessToken("raw-token");

    expect(redis.set.mock.calls[0]?.[2]).toBe(CACHE_TTL.TOKEN_BLACKLIST);
  });

  it("已过期或无法解析的 Token 不应写入黑名单", async () => {
    const expired = createService(() => ({
      exp: NOW - 10,
    }));
    await expired.service.blacklistAccessToken("expired");
    expect(expired.redis.set).not.toHaveBeenCalled();

    const invalid = createService(() => null);
    await invalid.service.blacklistAccessToken("invalid");
    expect(invalid.redis.set).not.toHaveBeenCalled();

    const nanExp = createService(() => ({ exp: Number.NaN }));
    await nanExp.service.blacklistAccessToken("nan-exp");
    expect(nanExp.redis.set).not.toHaveBeenCalled();
  });

  it("验签失败的伪造 Token 不应写入黑名单，也不应打错误日志", async () => {
    const error = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    const { service, redis } = createService(() => {
      throw new Error("invalid signature");
    });

    await expect(
      service.blacklistAccessToken("forged-token"),
    ).resolves.toBeUndefined();
    expect(redis.set).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("Refresh Token 不应写入 Access Token 黑名单", async () => {
    const { service, redis } = createService(() => ({
      exp: NOW + 604800,
      jti: "refresh-jti",
      tokenType: "refresh",
    }));

    await service.blacklistAccessToken("refresh-token");

    expect(redis.set).not.toHaveBeenCalled();
  });

  it("真实 JwtService：错密钥签发的大 exp 伪造 Token 被拒绝，真 Token 正常拉黑", async () => {
    const options = {
      signOptions: {
        algorithm: JWT_ALGORITHM as "HS256",
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
      verifyOptions: {
        algorithms: [JWT_ALGORITHM as "HS256"],
        issuer: JWT_ISSUER,
        audience: JWT_AUDIENCE,
      },
    };
    const jwt = new JwtService({
      secret: "test-secret-for-blacklist-449",
      ...options,
    });
    const forgedJwt = new JwtService({
      secret: "wrong-secret-for-blacklist-449",
      ...options,
    });
    const redis = createRedis();
    const service = new AuthTokenBlacklistService(jwt, redis as never);

    const forged = forgedJwt.sign(
      { sub: "1", tokenType: "access" },
      { expiresIn: 2147483647 },
    );
    await service.blacklistAccessToken(forged);
    expect(redis.set).not.toHaveBeenCalled();

    const legit = jwt.sign(
      { sub: "1", tokenType: "access" },
      { expiresIn: 300 },
    );
    await service.blacklistAccessToken(legit);
    expect(redis.set).toHaveBeenCalledWith(
      expect.stringMatching(/^auth:blacklist:[0-9a-f]{64}$/),
      "1",
      300,
    );
  });

  it("Redis 写入失败应告警但不抛出", async () => {
    const error = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    const { service, redis } = createService(() => ({
      exp: NOW + 300,
    }));
    redis.set.mockRejectedValue(new Error("redis down"));

    await expect(
      service.blacklistAccessToken("raw-token"),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith("Token 黑名单写入失败", "redis down");
  });

  it("hashToken 应对相同输入稳定且不包含原文", () => {
    const { service } = createService(() => null);
    const first = service.hashToken("raw-token");
    const second = service.hashToken("raw-token");

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain("raw-token");
  });

  it("查询黑名单时应使用 Token 哈希命中的 key", async () => {
    const { service, redis } = createService(() => null);
    redis.get.mockResolvedValue("1");

    await expect(service.isAccessTokenBlacklisted("raw-token")).resolves.toBe(
      true,
    );
    expect(redis.get).toHaveBeenCalledWith(
      `auth:blacklist:${service.hashToken("raw-token")}`,
    );

    redis.get.mockResolvedValue(null);
    await expect(service.isAccessTokenBlacklisted("raw-token")).resolves.toBe(
      false,
    );
  });

  it("查询黑名单读取失败时应向上抛出，交由调用方拒绝撤销", async () => {
    const { service, redis } = createService(() => null);
    redis.get.mockRejectedValue(new Error("redis down"));

    await expect(service.isAccessTokenBlacklisted("raw-token")).rejects.toThrow(
      "redis down",
    );
  });
});

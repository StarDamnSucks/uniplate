import { describe, expect, it, vi } from "vitest";
import { AuthTokenRotationService } from "../auth-token-rotation.service";

/** 构造 Rotation 服务依赖 */
function createService() {
  const evalMock = vi.fn();
  const redis = {
    getClient: () => ({ eval: evalMock }),
    get: vi.fn(),
    set: vi.fn().mockResolvedValue(undefined),
    del: vi.fn(),
  };
  const prisma = {
    sysUser: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  const jwt = {
    decode: vi.fn(),
  };
  const service = new AuthTokenRotationService(
    jwt as any,
    prisma as any,
    redis as any,
  );

  return { service, redis, prisma, jwt, evalMock };
}

describe("AuthTokenRotationService.verifyRotation", () => {
  it("Redis key 缺失时应重建状态并允许合法刷新", async () => {
    const { service, redis, prisma, evalMock } = createService();
    evalMock.mockResolvedValue(-2);

    const result = await service.verifyRotation(
      BigInt(1),
      "jti-current",
      "current-hash",
    );

    expect(result.valid).toBe(true);
    expect(redis.set).toHaveBeenCalledWith(
      "auth:rt:1",
      "jti-current",
      604800,
    );
    expect(prisma.sysUser.findUnique).not.toHaveBeenCalled();
    expect(prisma.sysUser.updateMany).not.toHaveBeenCalled();
  });

  it("jti 漂移但数据库仍是当前 token 时应重建而不撤销", async () => {
    const { service, redis, prisma, evalMock } = createService();
    evalMock.mockResolvedValue(-1);
    prisma.sysUser.findUnique.mockResolvedValue({
      refreshTokenHash: "current-hash",
    });

    const result = await service.verifyRotation(
      BigInt(1),
      "jti-current",
      "current-hash",
    );

    expect(result.valid).toBe(true);
    expect(redis.set).toHaveBeenCalledWith(
      "auth:rt:1",
      "jti-current",
      604800,
    );
    expect(prisma.sysUser.updateMany).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it("数据库已换成新 token 时应拒绝旧请求且不撤销新会话", async () => {
    const { service, redis, prisma, evalMock } = createService();
    evalMock.mockResolvedValue(-1);
    prisma.sysUser.findUnique.mockResolvedValue({
      refreshTokenHash: "new-hash",
    });

    const result = await service.verifyRotation(
      BigInt(1),
      "jti-old",
      "old-hash",
    );

    expect(result.valid).toBe(false);
    expect(prisma.sysUser.updateMany).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();
  });

  it("jti 匹配时应返回 valid，并原子刷新 TTL", async () => {
    const { service, evalMock } = createService();
    evalMock.mockResolvedValue(0);

    const result = await service.verifyRotation(BigInt(1), "jti-abc", "hash");

    expect(result.valid).toBe(true);
    expect(evalMock).toHaveBeenCalledWith(
      expect.stringContaining("SETEX"),
      1,
      "auth:rt:1",
      "jti-abc",
      "604800",
    );
  });
});

describe("AuthTokenRotationService.storeRotationJti", () => {
  it("应存储 jti，而不是秒级 iat", async () => {
    const { service, redis, jwt } = createService();
    jwt.decode.mockReturnValue({ jti: "jti-abc", iat: 100 });

    await service.storeRotationJti(BigInt(1), "refresh-token");

    expect(redis.set).toHaveBeenCalledWith("auth:rt:1", "jti-abc", 604800);
  });

  it("应同时存储 token family，供复用检测区分新旧会话", async () => {
    const { service, redis, jwt } = createService();
    jwt.decode.mockReturnValue({ jti: "jti-abc", fam: "fam-1" });

    await service.storeRotationJti(BigInt(1), "refresh-token");

    expect(redis.set).toHaveBeenCalledWith("auth:rt:1", "jti-abc", 604800);
    expect(redis.set).toHaveBeenCalledWith(
      "auth:rt:fam:1",
      "fam-1",
      604800,
    );
  });

  it("Token 缺少 jti 时不应写入 Redis", async () => {
    const { service, redis, jwt } = createService();
    jwt.decode.mockReturnValue({ iat: 100 });

    await service.storeRotationJti(BigInt(1), "refresh-token");

    expect(redis.set).not.toHaveBeenCalled();
  });
});

describe("AuthTokenRotationService.clearRotationKey", () => {
  it("应同时清理 jti 与 family 状态", async () => {
    const { service, redis } = createService();

    await service.clearRotationKey(1);

    expect(redis.del).toHaveBeenCalledWith("auth:rt:1");
    expect(redis.del).toHaveBeenCalledWith("auth:rt:fam:1");
  });
});

describe("AuthTokenRotationService.detectReuse", () => {
  it("同一 family 内已轮换的旧 token 重放应判定为复用", async () => {
    const { service, redis } = createService();
    redis.get.mockResolvedValue("fam-current");

    const result = await service.detectReuse(
      BigInt(1),
      "jti-old",
      "fam-current",
    );

    expect(result).toEqual({ reuse: true });
    expect(redis.get).toHaveBeenCalledWith("auth:rt:fam:1");
  });

  it("已被新登录取代的旧 family 重放不应吊销当前会话", async () => {
    const { service, redis } = createService();
    redis.get.mockResolvedValue("fam-current");

    const result = await service.detectReuse(BigInt(1), "jti-old", "fam-old");

    expect(result).toEqual({ reuse: false });
  });

  it("family 状态缺失时应保守判定为复用", async () => {
    const { service, redis } = createService();
    redis.get.mockResolvedValue(null);

    const result = await service.detectReuse(BigInt(1), "jti-old", "fam-old");

    expect(result).toEqual({ reuse: true });
  });

  it("Redis 不可用时应保守判定为复用", async () => {
    const { service, redis } = createService();
    redis.get.mockRejectedValue(new Error("redis down"));

    const result = await service.detectReuse(BigInt(1), "jti-old", "fam-old");

    expect(result).toEqual({ reuse: true });
  });
});

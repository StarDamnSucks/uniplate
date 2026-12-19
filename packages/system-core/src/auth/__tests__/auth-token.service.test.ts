/**
 * @file 认证令牌服务单元测试
 *
 * 验证 Refresh Token 使用 HMAC-SHA256 存储与比较，不再受 bcrypt 72 字节截断影响。
 */

import * as bcrypt from "bcryptjs";
import { AuthTokenService } from "../auth-token.service";
import { SESSION_ABSOLUTE_TTL } from "../auth.constants";

const mockJwt = {
  sign: vi.fn().mockReturnValue("signed-token"),
  verify: vi.fn(),
  decode: vi.fn(),
};

const mockPrisma = {
  sysUser: {
    update: vi.fn(),
    updateMany: vi.fn(),
    findUnique: vi.fn(),
  },
};

describe("AuthTokenService refresh token 哈希", () => {
  let service: AuthTokenService;

  beforeEach(() => {
    vi.stubEnv("JWT_SECRET", "unit-test-secret-with-enough-length");
    service = new AuthTokenService(mockJwt as any, mockPrisma as any);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("存储的哈希应为 64 位 HMAC 而非 bcrypt", async () => {
    mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

    await service.storeRefreshToken(BigInt(1), "refresh-token-a");

    const stored = mockPrisma.sysUser.updateMany.mock.calls[0]?.[0].data
      .refreshTokenHash as string;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
  });

  it("不同 Refresh Token 的哈希不应相同", async () => {
    mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

    await service.storeRefreshToken(BigInt(1), "refresh-token-a");
    await service.storeRefreshToken(BigInt(1), "refresh-token-b");

    const first = mockPrisma.sysUser.updateMany.mock.calls[0]?.[0].data
      .refreshTokenHash as string;
    const second = mockPrisma.sysUser.updateMany.mock.calls[1]?.[0].data
      .refreshTokenHash as string;
    expect(first).not.toBe(second);
  });

  it("validateRefreshToken 应命中正确 token 并拒绝其他 token", async () => {
    mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });
    await service.storeRefreshToken(BigInt(1), "refresh-token-a");
    const hash = mockPrisma.sysUser.updateMany.mock.calls[0]?.[0].data
      .refreshTokenHash as string;

    await expect(
      service.validateRefreshToken("refresh-token-a", hash),
    ).resolves.toBe(true);
    await expect(
      service.validateRefreshToken("refresh-token-b", hash),
    ).resolves.toBe(false);
  });

  it("兼容升级前的 bcrypt 哈希", async () => {
    const legacyHash = await bcrypt.hash("legacy-token", 4);

    await expect(
      service.validateRefreshToken("legacy-token", legacyHash),
    ).resolves.toBe(true);
  });

  it("签发的 Access/Refresh Token 应带明确的 tokenType", async () => {
    mockJwt.sign
      .mockReturnValueOnce("access-token")
      .mockReturnValueOnce("refresh-token");

    await service.generateTokens({
      userId: BigInt(1),
      username: "admin",
      nickname: "Admin",
      isAdmin: true,
      deptId: null,
      status: 1,
      roleIds: ["1"],
    });

    expect(mockJwt.sign.mock.calls[0]?.[0]).toMatchObject({
      tokenType: "access",
    });
    expect(mockJwt.sign.mock.calls[1]?.[0]).toMatchObject({
      tokenType: "refresh",
      sessionStart: expect.any(Number),
    });
  });

  it("Refresh Token 应携带 token family，轮换时保持同一 family", async () => {
    mockJwt.sign
      .mockReturnValueOnce("access-token")
      .mockReturnValueOnce("refresh-token");

    await service.generateTokens(
      {
        userId: BigInt(1),
        username: "admin",
        nickname: "Admin",
        isAdmin: true,
        deptId: null,
        status: 1,
        roleIds: ["1"],
      },
      1000,
      "fam-1",
    );

    expect(mockJwt.sign.mock.calls[1]?.[0]).toMatchObject({
      tokenType: "refresh",
      sessionStart: 1000,
      fam: "fam-1",
    });
  });

  it("首次签发应生成随机 token family", async () => {
    mockJwt.sign
      .mockReturnValueOnce("access-token")
      .mockReturnValueOnce("refresh-token");

    await service.generateTokens({
      userId: BigInt(1),
      username: "admin",
      nickname: "Admin",
      isAdmin: true,
      deptId: null,
      status: 1,
      roleIds: ["1"],
    });

    expect(mockJwt.sign.mock.calls[1]?.[0].fam).toEqual(expect.any(String));
  });

  it("verifyRefreshToken 应拒绝 Access Token", () => {
    mockJwt.verify.mockReturnValue({ sub: "1", tokenType: "access" });

    expect(() => service.verifyRefreshToken("access-token")).toThrow(
      "刷新令牌无效或已过期",
    );
  });

  it("verifyRefreshToken 应接受有效的 Refresh Token", () => {
    const sessionStart = Math.floor(Date.now() / 1000);
    mockJwt.verify.mockReturnValue({
      sub: "1",
      tokenType: "refresh",
      jti: "jti-1",
      sessionStart,
    });

    expect(service.verifyRefreshToken("refresh-token")).toMatchObject({
      sub: "1",
      tokenType: "refresh",
      jti: "jti-1",
      sessionStart,
    });
  });

  it("超过绝对会话上限时应拒绝刷新", () => {
    mockJwt.verify.mockReturnValue({
      sub: "1",
      tokenType: "refresh",
      jti: "jti-1",
      sessionStart: Math.floor(Date.now() / 1000) - SESSION_ABSOLUTE_TTL - 1,
    });

    expect(() => service.verifyRefreshToken("refresh-token")).toThrow(
      "最长有效期",
    );
  });

  describe("storeRefreshToken 条件更新", () => {
    it("旧哈希不匹配时应返回 success=false（并发刷新被拒）", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      const result = await service.storeRefreshToken(
        BigInt(1),
        "new-token",
        "stale-hash",
      );

      expect(result).toEqual({ success: false });
      expect(mockPrisma.sysUser.updateMany.mock.calls[0]?.[0]).toMatchObject({
        where: { userId: BigInt(1), refreshTokenHash: "stale-hash" },
      });
    });

    it("无旧哈希且目标不可写时应返回 success=false", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token"),
      ).resolves.toEqual({ success: false });
    });
  });

  describe("revokeSessionIfMatches", () => {
    it("当前会话匹配时应清空哈希并递增 authVersion", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "current-token"),
      ).resolves.toBe(true);

      expect(mockPrisma.sysUser.updateMany.mock.calls[0]?.[0].data).toEqual({
        refreshTokenHash: null,
        authVersion: { increment: 1 },
      });
    });

    it("旧 RT（非当前会话）不应撤销当前会话", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        refreshTokenHash: "hmac-of-something-else",
      });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "old-token"),
      ).resolves.toBe(false);
    });

    it("兼容 bcrypt 旧哈希：比对通过后条件更新", async () => {
      const legacyHash = await bcrypt.hash("legacy-token", 4);
      mockPrisma.sysUser.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 1 });
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        refreshTokenHash: legacyHash,
      });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "legacy-token"),
      ).resolves.toBe(true);
      // 条件更新必须锁定读到的旧哈希，避免覆盖并发登录写入的新值
      expect(mockPrisma.sysUser.updateMany.mock.calls[1]?.[0]).toMatchObject({
        where: { userId: BigInt(1), refreshTokenHash: legacyHash },
      });
    });
  });

  describe("revokeSessionByHash", () => {
    it("应按读到的当前哈希条件吊销会话并递增 authVersion", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.revokeSessionByHash(BigInt(1), "stored-hash"),
      ).resolves.toBe(true);

      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), refreshTokenHash: "stored-hash" },
        data: { refreshTokenHash: null, authVersion: { increment: 1 } },
      });
    });

    it("哈希已变化时不应吊销（避免误伤新会话）", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.revokeSessionByHash(BigInt(1), "stale-hash"),
      ).resolves.toBe(false);
    });
  });

  describe("revokeAllSessions", () => {
    it("应清空哈希并递增 authVersion", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(service.revokeAllSessions(BigInt(1))).resolves.toBe(true);

      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        data: { refreshTokenHash: null, authVersion: { increment: 1 } },
      });
    });

    it("用户不存在时应返回 false", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.revokeAllSessions(BigInt(999))).resolves.toBe(false);
    });
  });

  describe("verifyAccessToken", () => {
    it("应接受无 jti 的 access 令牌", () => {
      mockJwt.verify.mockReturnValue({ sub: "5", tokenType: "access" });
      expect(service.verifyAccessToken("at")).toEqual({ sub: "5" });
    });

    it("应拒绝带 jti 的令牌（refresh 令牌特征）", () => {
      mockJwt.verify.mockReturnValue({
        sub: "5",
        tokenType: "access",
        jti: "jti-1",
      });
      expect(() => service.verifyAccessToken("at")).toThrow("访问令牌无效");
    });

    it("应拒绝 tokenType 非 access 的令牌", () => {
      mockJwt.verify.mockReturnValue({ sub: "5", tokenType: "refresh" });
      expect(() => service.verifyAccessToken("rt")).toThrow("访问令牌无效");
    });

    it("验签失败时应抛出统一错误而不是 500", () => {
      mockJwt.verify.mockImplementation(() => {
        throw new Error("invalid signature");
      });
      expect(() => service.verifyAccessToken("bad")).toThrow(
        "访问令牌无效或已过期",
      );
    });
  });
});

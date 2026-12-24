/**
 * @file 认证令牌服务单元测试
 *
 * 验证 Refresh Token 使用 HMAC-SHA256 存储与比较，不再受 bcrypt 72 字节截断影响。
 */

import { createHmac } from "node:crypto";
import {
  InternalServerErrorException,
  UnauthorizedException,
} from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";
import * as bcrypt from "bcryptjs";
import {
  ACCESS_TOKEN_EXPIRES_IN,
  SESSION_ABSOLUTE_TTL,
} from "../auth.constants";
import { AuthTokenService } from "../auth-token.service";

// 包装真实实现，既能验证 bcrypt 兼容分支的调用边界，又不改变实际校验行为
vi.mock("bcryptjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bcryptjs")>();
  // bcryptjs 是 CJS 包，importOriginal 可能把函数挂在 default 上
  const real =
    (actual as unknown as { default?: typeof actual }).default ?? actual;
  return { ...real, compare: vi.fn(real.compare) };
});

const TEST_SECRET = "unit-test-secret-with-enough-length";
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const mockJwt = {
  sign: vi.fn(),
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

/** 计算测试所用 HMAC，避免只断言哈希格式而无法发现算法/密钥变化 */
function hmac(token: string): string {
  return createHmac("sha256", TEST_SECRET).update(token).digest("hex");
}

/** 断言同步逻辑抛出指定错误码与文案的 UnauthorizedException */
function expectUnauthorized(
  fn: () => unknown,
  code: number,
  message: string,
): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(UnauthorizedException);
  expect((caught as UnauthorizedException).getResponse()).toEqual({
    code,
    message,
  });
}

/** 断言异步逻辑以指定错误码与文案的异常结束 */
async function expectRejectedWith(
  promise: Promise<unknown>,
  ctor: new (...args: never[]) => Error,
  response: { code: number; message: string },
): Promise<void> {
  const caught = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(caught).toBeInstanceOf(ctor);
  expect(
    (caught as { getResponse: () => unknown }).getResponse(),
  ).toEqual(response);
}

describe("AuthTokenService", () => {
  let service: AuthTokenService;

  beforeEach(() => {
    vi.stubEnv("JWT_SECRET", TEST_SECRET);
    mockJwt.sign.mockReset().mockReturnValue("signed-token");
    mockJwt.verify.mockReset();
    mockJwt.decode.mockReset();
    mockPrisma.sysUser.update.mockReset();
    mockPrisma.sysUser.updateMany.mockReset();
    mockPrisma.sysUser.findUnique.mockReset();
    vi.mocked(bcrypt.compare).mockClear();
    service = new AuthTokenService(mockJwt as any, mockPrisma as any);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  describe("generateTokens", () => {
    it("Access Token 应包含完整用户信息且不泄露 status", async () => {
      mockJwt.sign
        .mockReturnValueOnce("access-token")
        .mockReturnValueOnce("refresh-token");

      const result = await service.generateTokens(
        {
          userId: BigInt(123),
          username: "alice",
          nickname: "Alice",
          isAdmin: true,
          deptId: BigInt(456),
          status: 1,
          roleIds: ["2", "3"],
          mustChangePassword: true,
          authVersion: 7,
        },
        1000,
        "fam-1",
      );

      expect(result.accessToken).toBe("access-token");
      expect(result.refreshToken).toBe("refresh-token");
      expect(result.refreshJti).toMatch(UUID_V4_RE);
      expect(mockJwt.sign).toHaveBeenNthCalledWith(
        1,
        {
          sub: "123",
          username: "alice",
          userType: "admin",
          tokenType: "access",
          isAdmin: true,
          nickname: "Alice",
          deptId: "456",
          roleIds: ["2", "3"],
          mustChangePassword: true,
          authVersion: 7,
        },
        { expiresIn: ACCESS_TOKEN_EXPIRES_IN },
      );
      expect(mockJwt.sign).toHaveBeenNthCalledWith(
        2,
        {
          sub: "123",
          jti: result.refreshJti,
          tokenType: "refresh",
          sessionStart: 1000,
          fam: "fam-1",
        },
        { expiresIn: "7d" },
      );
    });

    it("可选字段缺省时使用安全默认值并按当前时间生成 sessionStart", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));
      const nowSeconds = Math.floor(Date.now() / 1000);

      const result = await service.generateTokens({
        userId: BigInt(1),
        username: "admin",
        nickname: "Admin",
        isAdmin: false,
        deptId: null,
        status: 1,
        roleIds: [],
      });

      expect(mockJwt.sign).toHaveBeenNthCalledWith(
        1,
        {
          sub: "1",
          username: "admin",
          userType: "admin",
          tokenType: "access",
          isAdmin: false,
          nickname: "Admin",
          deptId: null,
          roleIds: [],
          mustChangePassword: false,
          authVersion: 0,
        },
        { expiresIn: ACCESS_TOKEN_EXPIRES_IN },
      );
      expect(mockJwt.sign.mock.calls[1]?.[0]).toEqual({
        sub: "1",
        jti: result.refreshJti,
        tokenType: "refresh",
        sessionStart: nowSeconds,
        fam: expect.stringMatching(UUID_V4_RE),
      });
      expect(mockJwt.sign.mock.calls[1]?.[1]).toEqual({ expiresIn: "7d" });
    });

    it("roleIds 缺省时 Access payload 回退为空数组", async () => {
      await service.generateTokens({
        userId: BigInt(1),
        username: "admin",
        nickname: "Admin",
        isAdmin: false,
        deptId: null,
        status: 1,
        roleIds: undefined as unknown as string[],
      });

      expect(mockJwt.sign.mock.calls[0]?.[0]).toMatchObject({ roleIds: [] });
    });

    it("每次签发应生成不同的随机 token family 与 jti", async () => {
      const user = {
        userId: BigInt(1),
        username: "admin",
        nickname: "Admin",
        isAdmin: true,
        deptId: null,
        status: 1,
        roleIds: ["1"],
      };

      const first = await service.generateTokens(user, 1000);
      const second = await service.generateTokens(user, 1000);

      const firstRefresh = mockJwt.sign.mock.calls[1]?.[0] as {
        jti: string;
        fam: string;
      };
      const secondRefresh = mockJwt.sign.mock.calls[3]?.[0] as {
        jti: string;
        fam: string;
      };
      expect(first.refreshJti).toMatch(UUID_V4_RE);
      expect(second.refreshJti).toMatch(UUID_V4_RE);
      expect(first.refreshJti).not.toBe(second.refreshJti);
      expect(firstRefresh.jti).toBe(first.refreshJti);
      expect(secondRefresh.jti).toBe(second.refreshJti);
      expect(firstRefresh.fam).toMatch(UUID_V4_RE);
      expect(secondRefresh.fam).toMatch(UUID_V4_RE);
      expect(firstRefresh.fam).not.toBe(secondRefresh.fam);
    });
  });

  describe("verifyRefreshToken", () => {
    it("应接受有效的 Refresh Token 并返回解码载荷", () => {
      const sessionStart = Math.floor(Date.now() / 1000);
      const payload = {
        sub: "1",
        tokenType: "refresh",
        jti: "jti-1",
        sessionStart,
      };
      mockJwt.verify.mockReturnValue(payload);

      expect(service.verifyRefreshToken("refresh-token")).toBe(payload);
      expect(mockJwt.verify).toHaveBeenCalledWith("refresh-token");
    });

    it.each([
      ["缺少 sub", { tokenType: "refresh", jti: "jti-1" }],
      ["sub 为空字符串", { sub: "", tokenType: "refresh", jti: "jti-1" }],
      ["缺少 jti", { sub: "1", tokenType: "refresh" }],
      ["tokenType 非 refresh", { sub: "1", tokenType: "access", jti: "jti-1" }],
      ["tokenType 缺失", { sub: "1", jti: "jti-1" }],
    ])("应拒绝%s 的令牌", (_name, payload) => {
      mockJwt.verify.mockReturnValue(payload);

      expectUnauthorized(
        () => service.verifyRefreshToken("refresh-token"),
        ERROR_CODES.AUTH_REFRESH_INVALID,
        "刷新令牌无效或已过期",
      );
    });

    it("缺少 sessionStart 时应回退到 iat", () => {
      const now = Math.floor(Date.now() / 1000);
      mockJwt.verify.mockReturnValue({
        sub: "1",
        tokenType: "refresh",
        jti: "jti-1",
        iat: now - 10,
      });

      expect(service.verifyRefreshToken("refresh-token")).toMatchObject({
        sub: "1",
        iat: now - 10,
      });
    });

    it("sessionStart 与 iat 都缺失时应拒绝刷新", () => {
      mockJwt.verify.mockReturnValue({
        sub: "1",
        tokenType: "refresh",
        jti: "jti-1",
      });

      expectUnauthorized(
        () => service.verifyRefreshToken("refresh-token"),
        ERROR_CODES.AUTH_SESSION_REVOKED,
        "会话已超过最长有效期，请重新登录",
      );
    });

    it("恰好达到绝对会话上限时仍有效", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));
      const now = Math.floor(Date.now() / 1000);
      mockJwt.verify.mockReturnValue({
        sub: "1",
        tokenType: "refresh",
        jti: "jti-1",
        sessionStart: now - SESSION_ABSOLUTE_TTL,
      });

      expect(service.verifyRefreshToken("refresh-token")).toMatchObject({
        sub: "1",
      });
    });

    it("超过绝对会话上限 1 秒时应拒绝刷新并保留会话撤销错误码", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));
      const now = Math.floor(Date.now() / 1000);
      mockJwt.verify.mockReturnValue({
        sub: "1",
        tokenType: "refresh",
        jti: "jti-1",
        sessionStart: now - SESSION_ABSOLUTE_TTL - 1,
      });

      expectUnauthorized(
        () => service.verifyRefreshToken("refresh-token"),
        ERROR_CODES.AUTH_SESSION_REVOKED,
        "会话已超过最长有效期，请重新登录",
      );
    });

    it("jwtService.verify 抛普通错误时应转换为 UnauthorizedException", () => {
      mockJwt.verify.mockImplementation(() => {
        throw new Error("invalid signature");
      });

      expectUnauthorized(
        () => service.verifyRefreshToken("bad-token"),
        ERROR_CODES.AUTH_REFRESH_INVALID,
        "刷新令牌无效或已过期",
      );
    });
  });

  describe("revokeSessionIfMatches", () => {
    it("当前会话匹配时应按 HMAC 条件清空哈希并递增 authVersion", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "current-token"),
      ).resolves.toBe(true);

      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), refreshTokenHash: hmac("current-token") },
        data: { refreshTokenHash: null, authVersion: { increment: 1 } },
      });
      expect(mockPrisma.sysUser.findUnique).not.toHaveBeenCalled();
    });

    it("旧 RT（非当前会话）应返回 false 且不撤销当前会话", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        refreshTokenHash: "hmac-of-something-else",
      });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "old-token"),
      ).resolves.toBe(false);

      expect(mockPrisma.sysUser.findUnique).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        select: { refreshTokenHash: true },
      });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledTimes(1);
    });

    it("非 bcrypt 哈希不会调用 bcrypt.compare", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        refreshTokenHash: hmac("old-token"),
      });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "old-token"),
      ).resolves.toBe(false);
      expect(vi.mocked(bcrypt.compare)).not.toHaveBeenCalled();
    });

    it.each([
      ["用户不存在", null],
      ["用户哈希为空", { refreshTokenHash: null }],
    ])("%s时应返回 false 而不是抛错", async (_name, user) => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.sysUser.findUnique.mockResolvedValue(user);

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "old-token"),
      ).resolves.toBe(false);
    });

    it("兼容 bcrypt 旧哈希：比对通过后按旧哈希条件更新", async () => {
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
      expect(mockPrisma.sysUser.updateMany).toHaveBeenNthCalledWith(2, {
        where: { userId: BigInt(1), refreshTokenHash: legacyHash },
        data: { refreshTokenHash: null, authVersion: { increment: 1 } },
      });
      expect(mockPrisma.sysUser.findUnique).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        select: { refreshTokenHash: true },
      });
    });

    it("bcrypt 旧哈希比对失败时返回 false 且不做第二次更新", async () => {
      const legacyHash = await bcrypt.hash("legacy-token", 4);
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        refreshTokenHash: legacyHash,
      });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "wrong-token"),
      ).resolves.toBe(false);
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledTimes(1);
    });

    it("bcrypt 兼容更新未命中并发变化时返回 false", async () => {
      const legacyHash = await bcrypt.hash("legacy-token", 4);
      mockPrisma.sysUser.updateMany
        .mockResolvedValueOnce({ count: 0 })
        .mockResolvedValueOnce({ count: 0 });
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        refreshTokenHash: legacyHash,
      });

      await expect(
        service.revokeSessionIfMatches(BigInt(1), "legacy-token"),
      ).resolves.toBe(false);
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
      mockJwt.verify.mockReturnValue({
        sub: "5",
        tokenType: "access",
        authVersion: 3,
      });

      expect(service.verifyAccessToken("at")).toEqual({
        sub: "5",
        authVersion: 3,
      });
      expect(mockJwt.verify).toHaveBeenCalledWith("at");
    });

    it("应接受缺省 tokenType 的旧 access 令牌，缺失 authVersion 按 0 处理", () => {
      mockJwt.verify.mockReturnValue({ sub: "5" });

      expect(service.verifyAccessToken("at")).toEqual({
        sub: "5",
        authVersion: 0,
      });
    });

    it.each([
      ["缺少 sub", { tokenType: "access" }],
      ["sub 为空字符串", { sub: "", tokenType: "access" }],
    ])("应拒绝%s 的令牌并保留 AUTH_TOKEN_INVALID", (_name, payload) => {
      mockJwt.verify.mockReturnValue(payload);

      expectUnauthorized(
        () => service.verifyAccessToken("at"),
        ERROR_CODES.AUTH_TOKEN_INVALID,
        "访问令牌无效",
      );
    });

    it("应拒绝带 jti 的令牌（refresh 令牌特征）", () => {
      mockJwt.verify.mockReturnValue({
        sub: "5",
        tokenType: "access",
        jti: "jti-1",
      });

      expectUnauthorized(
        () => service.verifyAccessToken("at"),
        ERROR_CODES.AUTH_TOKEN_INVALID,
        "访问令牌无效",
      );
    });

    it("应拒绝 tokenType 非 access 的令牌", () => {
      mockJwt.verify.mockReturnValue({ sub: "5", tokenType: "refresh" });

      expectUnauthorized(
        () => service.verifyAccessToken("rt"),
        ERROR_CODES.AUTH_TOKEN_INVALID,
        "访问令牌无效",
      );
    });

    it("验签失败时应抛出统一错误而不是 500", () => {
      mockJwt.verify.mockImplementation(() => {
        throw new Error("invalid signature");
      });

      expectUnauthorized(
        () => service.verifyAccessToken("bad"),
        ERROR_CODES.AUTH_TOKEN_EXPIRED,
        "访问令牌无效或已过期",
      );
    });
  });

  describe("refresh token 哈希", () => {
    it("存储的哈希应为基于 JWT_SECRET 的 HMAC-SHA256", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.storeRefreshToken(BigInt(1), "refresh-token-a"),
      ).resolves.toEqual({ success: true });

      const expected = hmac("refresh-token-a");
      expect(expected).toMatch(/^[0-9a-f]{64}$/);
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        data: { refreshTokenHash: expected },
      });
    });

    it("不同 Refresh Token 的哈希不应相同", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await service.storeRefreshToken(BigInt(1), "refresh-token-a");
      await service.storeRefreshToken(BigInt(1), "refresh-token-b");

      const first = mockPrisma.sysUser.updateMany.mock.calls[0]?.[0].data
        .refreshTokenHash as string;
      const second = mockPrisma.sysUser.updateMany.mock.calls[1]?.[0].data
        .refreshTokenHash as string;
      expect(first).toBe(hmac("refresh-token-a"));
      expect(second).toBe(hmac("refresh-token-b"));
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

    it("存储哈希长度异常时应直接返回 false", async () => {
      await expect(
        service.validateRefreshToken("refresh-token-a", "abcd"),
      ).resolves.toBe(false);
      await expect(
        service.validateRefreshToken("refresh-token-a", "zz".repeat(32)),
      ).resolves.toBe(false);
    });

    it("兼容升级前的 bcrypt 哈希：匹配返回 true，不匹配返回 false", async () => {
      const legacyHash = await bcrypt.hash("legacy-token", 4);

      await expect(
        service.validateRefreshToken("legacy-token", legacyHash),
      ).resolves.toBe(true);
      await expect(
        service.validateRefreshToken("wrong-token", legacyHash),
      ).resolves.toBe(false);
    });

    it("JWT_SECRET 缺失时应以 5xx 领域异常失败", async () => {
      vi.stubEnv("JWT_SECRET", "");
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expectRejectedWith(
        service.storeRefreshToken(BigInt(1), "refresh-token-a"),
        InternalServerErrorException,
        {
          code: ERROR_CODES.INTERNAL_ERROR,
          message: "认证服务配置错误：JWT_SECRET 未设置",
        },
      );
      expect(mockPrisma.sysUser.updateMany).not.toHaveBeenCalled();
    });
  });

  describe("storeRefreshToken 条件更新", () => {
    it("旧哈希匹配时应更新为新哈希并返回 success=true", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token", "old-hash"),
      ).resolves.toEqual({ success: true });

      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), refreshTokenHash: "old-hash" },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });

    it("旧哈希不匹配时应返回 success=false（并发刷新被拒）", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      const result = await service.storeRefreshToken(
        BigInt(1),
        "new-token",
        "stale-hash",
      );

      expect(result).toEqual({ success: false });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), refreshTokenHash: "stale-hash" },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });

    it("无旧哈希且目标不可写时应返回 success=false，并不按哈希条件更新", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token"),
      ).resolves.toEqual({ success: false });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });

    it("旧哈希为空字符串时按无旧哈希处理", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token", ""),
      ).resolves.toEqual({ success: true });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });

    it("传入 expectedAuthVersion 时应按 authVersion 条件更新（CAS）", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token", undefined, 3),
      ).resolves.toEqual({ success: true });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), authVersion: 3 },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });

    it("expectedAuthVersion 为 0 时也必须按 CAS 条件更新，不能按真值判断省略", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token", undefined, 0),
      ).resolves.toEqual({ success: true });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), authVersion: 0 },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });

    it("authVersion 已变化（count=0）时返回 success=false，旧密码会话不能落库", async () => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.storeRefreshToken(BigInt(1), "new-token", undefined, 2),
      ).resolves.toEqual({ success: false });
      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1), authVersion: 2 },
        data: { refreshTokenHash: hmac("new-token") },
      });
    });
  });

  describe("clearRefreshToken", () => {
    it.each([
      [BigInt(5), BigInt(5)],
      [6, BigInt(6)],
      ["7", BigInt(7)],
    ])("应幂等清空 %s 对应会话的哈希", async (input, expected) => {
      mockPrisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

      await expect(service.clearRefreshToken(input)).resolves.toBeUndefined();

      expect(mockPrisma.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: expected },
        data: { refreshTokenHash: null },
      });
    });
  });
});

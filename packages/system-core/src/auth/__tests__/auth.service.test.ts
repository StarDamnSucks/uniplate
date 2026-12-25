/**
 * @file 认证服务单元测试
 *
 * 测试 AuthService（编排层）的核心业务逻辑：
 * - 登录：锁定检查 → 用户验证 → 密码验证 → 状态检查 → 令牌签发
 * - 刷新：CSRF 校验 → 哈希比对 → Rotation 检测 → 新令牌签发
 * - 登出：清除 RT 哈希 + 黑名单
 *
 * 遵循重构后的分层架构，Mock 子服务方法而非底层 Prisma/Redis。
 * AuthService 仅负责编排，不直接操作 JWT/Redis。
 */

import { AuthService } from "../auth.service";
import {
  ForbiddenException,
  UnauthorizedException,
  Logger,
} from "@nestjs/common";
import { ERROR_CODES } from "@uniplate/contracts";

describe("AuthService", () => {
  let authService: AuthService;

  // Mock 子服务：遵循重构后的分层架构
  const mockAuthToken = {
    generateTokens: vi.fn(),
    storeRefreshToken: vi.fn(),
    clearRefreshToken: vi.fn(),
    verifyRefreshToken: vi.fn(),
    verifyAccessToken: vi.fn(),
    validateRefreshToken: vi.fn(),
    revokeSessionIfMatches: vi.fn(),
    revokeSessionByHash: vi.fn(),
    revokeAllSessions: vi.fn(),
  };

  const mockAuthTokenBlacklist = {
    blacklistAccessToken: vi.fn(),
    isAccessTokenBlacklisted: vi.fn(),
  };

  const mockAuthTokenRotation = {
    verifyRotation: vi.fn(),
    storeRotationJti: vi.fn(),
    clearRotationKey: vi.fn(),
    detectReuse: vi.fn(),
  };

  const mockAuthSecurity = {
    reserveLoginAttempt: vi.fn(),
    getFailKey: vi.fn(),
    getAccountFailKey: vi.fn(),
    verifyPassword: vi.fn(),
    hashPassword: vi.fn(),
    verifyDummyPassword: vi.fn(),
    clearLoginFailures: vi.fn(),
    clearAccountFailures: vi.fn(),
    generateCsrfToken: vi.fn(),
    unlockAccount: vi.fn(),
  };

  const mockAuthUser = {
    findByUsername: vi.fn(),
    findById: vi.fn(),
    getCurrentUser: vi.fn(),
    getUserRoleIds: vi.fn(),
    updateLoginInfo: vi.fn(),
    findCredentialById: vi.fn(),
    updatePassword: vi.fn(),
    upgradePasswordHash: vi.fn(),
    deleteSelfAccount: vi.fn(),
    exportAccountData: vi.fn(),
  };

  const mockCacheHelper = {
    invalidateFor: vi.fn(),
    clearUserStatusCache: vi.fn(),
  };

  const mockUserAccess = {
    findManageableUserByUsernameOrThrow: vi.fn(),
  };

  const mockPrivacyConsent = {
    recordLoginConsent: vi.fn(),
  };

  const mockLoginLogWriter = {
    record: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

    // 默认 mock：子服务方法静默通过
    mockAuthToken.storeRefreshToken.mockResolvedValue({ success: true });
    mockAuthTokenRotation.storeRotationJti.mockResolvedValue(undefined);
    mockAuthTokenRotation.verifyRotation.mockResolvedValue({ valid: true });
    mockAuthTokenBlacklist.blacklistAccessToken.mockResolvedValue(undefined);
    mockAuthTokenBlacklist.isAccessTokenBlacklisted.mockResolvedValue(false);
    mockAuthToken.clearRefreshToken.mockResolvedValue(undefined);
    mockAuthToken.revokeSessionIfMatches.mockResolvedValue(true);
    mockAuthToken.revokeSessionByHash.mockResolvedValue(true);
    mockAuthToken.revokeAllSessions.mockResolvedValue(true);
    mockAuthTokenRotation.detectReuse.mockResolvedValue({ reuse: false });
    mockAuthToken.verifyAccessToken.mockImplementation(() => {
      throw new UnauthorizedException("invalid");
    });
    mockAuthTokenRotation.clearRotationKey.mockResolvedValue(undefined);
    mockAuthSecurity.reserveLoginAttempt.mockResolvedValue(undefined);
    mockAuthSecurity.verifyPassword.mockResolvedValue({
      valid: true,
      needsRehash: false,
    });
    mockAuthSecurity.hashPassword.mockResolvedValue("argon2-hash");
    mockAuthSecurity.verifyDummyPassword.mockResolvedValue(undefined);
    mockAuthSecurity.getFailKey.mockReturnValue("auth:fail:test");
    mockAuthSecurity.getAccountFailKey.mockReturnValue(
      "auth:fail:account:test",
    );
    mockAuthSecurity.clearLoginFailures.mockResolvedValue(undefined);
    mockAuthSecurity.clearAccountFailures.mockResolvedValue(undefined);
    mockAuthSecurity.unlockAccount.mockResolvedValue(2);
    mockAuthUser.getUserRoleIds.mockResolvedValue(["1"]);
    mockAuthUser.updatePassword.mockResolvedValue(undefined);
    mockAuthUser.upgradePasswordHash.mockResolvedValue(true);
    mockAuthUser.deleteSelfAccount.mockResolvedValue(true);
    mockUserAccess.findManageableUserByUsernameOrThrow.mockResolvedValue({
      userId: BigInt(2),
      username: "admin",
      isAdmin: false,
      status: 1,
      deptId: null,
    });
    mockPrivacyConsent.recordLoginConsent.mockResolvedValue(undefined);
    mockLoginLogWriter.record.mockResolvedValue(undefined);

    authService = new AuthService(
      mockAuthToken as any,
      mockAuthTokenBlacklist as any,
      mockAuthTokenRotation as any,
      mockAuthSecurity as any,
      mockAuthUser as any,
      mockCacheHelper as any,
      mockUserAccess as any,
      mockPrivacyConsent as any,
      mockLoginLogWriter as any,
    );
  });

  // ──────────────────────────────────────────────
  // 登录流程
  // ──────────────────────────────────────────────

  describe("login", () => {
    const mockUser = {
      userId: BigInt(1),
      username: "admin",
      password: "hashed",
      status: 1,
      isAdmin: false,
      nickname: "Admin",
      deptId: BigInt(10),
      refreshTokenHash: null,
      authVersion: 3,
    };

    it("用户名不存在时应抛出 UnauthorizedException", async () => {
      mockAuthSecurity.verifyDummyPassword.mockResolvedValue(undefined);
      mockAuthUser.findByUsername.mockResolvedValue(null);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });

      await expect(
        authService.login("nonexistent", "password"),
      ).rejects.toThrow(UnauthorizedException);
    });

    it("密码错误时应抛出 UnauthorizedException", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: false, needsRehash: false });

      await expect(authService.login("admin", "wrong")).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockLoginLogWriter.record).toHaveBeenCalledWith(
        expect.objectContaining({ msg: "用户名或密码错误" }),
      );
    });

    it("账号已停用时应抛出 UnauthorizedException", async () => {
      mockAuthUser.findByUsername.mockResolvedValue({
        ...mockUser,
        status: 0,
      });
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });

      await expect(authService.login("admin", "correct")).rejects.toThrow(
        UnauthorizedException,
      );
      expect(mockLoginLogWriter.record).toHaveBeenCalledWith(
        expect.objectContaining({ msg: "用户名或密码错误" }),
      );
    });

    it("登录失败次数过多时应抛出锁定提示", async () => {
      mockAuthSecurity.reserveLoginAttempt.mockRejectedValue(
        new UnauthorizedException("登录失败次数过多，请稍后重试"),
      );

      await expect(authService.login("admin", "any")).rejects.toThrow(
        "登录失败次数过多",
      );
    });

    it("密码错误且账号维度超限时应提示锁定", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: false, needsRehash: false });
      mockAuthSecurity.reserveLoginAttempt.mockImplementation(
        (key: string) =>
          key === "auth:fail:account:test"
            ? Promise.reject(
                new UnauthorizedException("登录失败次数过多，请稍后重试"),
              )
            : Promise.resolve(undefined),
      );

      await expect(authService.login("admin", "wrong")).rejects.toThrow(
        "登录失败次数过多",
      );
    });

    it("密码正确时不应触发账号维度锁定（防定向锁号）", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("mock-csrf");

      await authService.login("admin", "admin123");

      expect(mockAuthSecurity.reserveLoginAttempt).not.toHaveBeenCalledWith(
        "auth:fail:account:test",
        expect.anything(),
        expect.anything(),
      );
    });

    it("登录成功应返回 accessToken、refreshToken 和 csrfToken", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("mock-csrf");

      const result = await authService.login("admin", "admin123");

      expect(result).toEqual({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
        csrfToken: "mock-csrf",
        mustChangePassword: false,
      });
      expect(mockPrivacyConsent.recordLoginConsent).toHaveBeenCalledWith(
        mockUser.userId,
        undefined,
        undefined,
      );
      expect(mockAuthSecurity.generateCsrfToken).toHaveBeenCalledWith();
    });

    it("旧哈希登录成功后应透明升级密码哈希", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({
        valid: true,
        needsRehash: true,
      });
      mockAuthSecurity.hashPassword.mockResolvedValue("upgraded-hash");
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });

      await authService.login("admin", "admin123");

      expect(mockAuthSecurity.hashPassword).toHaveBeenCalledWith("admin123");
      expect(mockAuthUser.upgradePasswordHash).toHaveBeenCalledWith(
        mockUser.userId,
        "hashed",
        "upgraded-hash",
      );
    });

    it("当前哈希登录时不应重复写入密码", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({
        valid: true,
        needsRehash: false,
      });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });

      await authService.login("admin", "admin123");

      expect(mockAuthUser.upgradePasswordHash).not.toHaveBeenCalled();
    });

    it("哈希升级失败不应影响登录成功", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({
        valid: true,
        needsRehash: true,
      });
      mockAuthSecurity.hashPassword.mockRejectedValue(new Error("boom"));
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });

      await expect(authService.login("admin", "admin123")).resolves.toEqual(
        expect.objectContaining({ accessToken: "mock-at" }),
      );
    });

    it("登录成功时应清除失败计数", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("mock-csrf");

      await authService.login("admin", "admin123");

      expect(mockAuthSecurity.clearLoginFailures).toHaveBeenCalledWith(
        "auth:fail:test",
      );
      expect(mockAuthSecurity.clearAccountFailures).toHaveBeenCalledWith(
        "auth:fail:account:test",
      );
      expect(mockAuthUser.updateLoginInfo).toHaveBeenCalledWith(
        mockUser.userId,
        undefined,
      );
    });

    it("会话创建失败时不应清除失败计数", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthToken.storeRefreshToken.mockResolvedValue({ success: false });

      await expect(authService.login("admin", "admin123")).rejects.toThrow(
        UnauthorizedException,
      );

      expect(mockAuthSecurity.clearLoginFailures).not.toHaveBeenCalled();
      expect(mockAuthSecurity.clearAccountFailures).not.toHaveBeenCalled();
    });

    it("登录期间改密/重置导致 authVersion 变化（CAS 失败）时应 401 且不建立会话", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthToken.storeRefreshToken.mockResolvedValue({ success: false });

      await expect(authService.login("admin", "admin123")).rejects.toThrow(
        UnauthorizedException,
      );

      expect(mockAuthToken.storeRefreshToken).toHaveBeenCalledWith(
        mockUser.userId,
        "mock-rt",
        undefined,
        mockUser.authVersion,
      );
      expect(mockAuthTokenRotation.storeRotationJti).not.toHaveBeenCalled();
      expect(mockAuthToken.storeRefreshToken).toHaveBeenCalledTimes(1);
    });

    it("登录成功后应存储 Refresh Token", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("mock-csrf");

      await authService.login("admin", "admin123");

      expect(mockAuthToken.storeRefreshToken).toHaveBeenCalledWith(
        mockUser.userId,
        "mock-rt",
        undefined,
        mockUser.authVersion,
      );
      expect(mockAuthTokenRotation.storeRotationJti).toHaveBeenCalledWith(
        mockUser.userId,
        "mock-rt",
      );
    });

    it("登录成功时记录登录日志", async () => {
      mockAuthUser.findByUsername.mockResolvedValue(mockUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "mock-at",
        refreshToken: "mock-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("mock-csrf");

      await authService.login("admin", "admin123");

      expect(mockLoginLogWriter.record).toHaveBeenCalledWith(
        expect.objectContaining({
          username: "admin",
          status: 1,
        }),
      );
    });

    it("用户不存在时记录登录失败日志", async () => {
      mockAuthSecurity.verifyDummyPassword.mockResolvedValue(undefined);
      mockAuthUser.findByUsername.mockResolvedValue(null);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });

      try {
        await authService.login("nobody", "password");
      } catch {}

      expect(mockLoginLogWriter.record).toHaveBeenCalledWith(
        expect.objectContaining({
          username: "nobody",
          status: 0,
          msg: "用户名或密码错误",
        }),
      );
    });

    it("超长用户名写入登录日志时应完整保留", async () => {
      mockAuthSecurity.verifyDummyPassword.mockResolvedValue(undefined);
      mockAuthUser.findByUsername.mockResolvedValue(null);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });

      const longUsername = "u".repeat(64);
      await expect(
        authService.login(longUsername, "password123"),
      ).rejects.toThrow("用户名或密码错误");

      const event = mockLoginLogWriter.record.mock.calls[0]?.[0];
      expect(event.username).toHaveLength(64);
    });
  });

  // ──────────────────────────────────────────────
  // 刷新令牌流程
  // ──────────────────────────────────────────────

  describe("refresh", () => {
    const mockUser = {
      userId: BigInt(1),
      username: "admin",
      nickname: "A",
      isAdmin: false,
      deptId: null,
      status: 1,
      refreshTokenHash: "stored-hash",
    };

    it("缺少 Refresh Token 时应抛出异常", async () => {
      await expect(
        authService.refresh({
          refreshToken: "",
          csrfToken: "csrf-abc",
          csrfHeader: "csrf-abc",
        }),
      ).rejects.toThrow("缺少刷新令牌");
    });

    it("CSRF 校验失败时应抛出异常", async () => {
      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "csrf-abc",
          csrfHeader: "wrong",
        }),
      ).rejects.toThrow("CSRF 校验失败");
    });

    it("缺少 CSRF Cookie 时应抛出异常", async () => {
      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "",
          csrfHeader: "csrf-abc",
        }),
      ).rejects.toThrow("CSRF 校验失败");
    });

    it("用户不存在时应抛出异常", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(null);

      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("用户不存在");
    });

    it("账号已停用时刷新应抛出异常", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue({ ...mockUser, status: 0 });

      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("账号已停用");
    });

    it("无存储的 Refresh Token 哈希时应抛出异常", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue({
        ...mockUser,
        refreshTokenHash: null,
      });

      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("刷新令牌不存在");
    });

    it("Refresh Token 哈希不匹配时应抛出异常", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(false);

      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("刷新令牌无效");
    });

    it("旧 Refresh Token 复用时应吊销当前会话并记录安全告警", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-old",
        fam: "fam-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(false);
      mockAuthTokenRotation.detectReuse.mockResolvedValue({ reuse: true });

      await expect(
        authService.refresh({
          refreshToken: "old-rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
          ip: "10.0.0.1",
          userAgent: "unit-test",
        }),
      ).rejects.toThrow("刷新令牌无效");

      expect(mockAuthTokenRotation.detectReuse).toHaveBeenCalledWith(
        BigInt(1),
        "jti-old",
        "fam-1",
      );
      expect(mockAuthToken.revokeSessionByHash).toHaveBeenCalledWith(
        BigInt(1),
        "stored-hash",
      );
      expect(mockAuthTokenRotation.clearRotationKey).toHaveBeenCalledWith(
        BigInt(1),
      );
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(1),
        fields: ["status"],
      });
      expect(mockLoginLogWriter.record).toHaveBeenCalledWith(
        expect.objectContaining({
          username: "admin",
          status: 0,
          msg: expect.stringContaining("刷新令牌复用"),
        }),
      );
    });

    it("旧会话 family 的 Refresh Token 重放不应吊销当前会话", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-old",
        fam: "fam-old",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(false);
      mockAuthTokenRotation.detectReuse.mockResolvedValue({ reuse: false });

      await expect(
        authService.refresh({
          refreshToken: "old-rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("刷新令牌无效");

      expect(mockAuthToken.revokeSessionByHash).not.toHaveBeenCalled();
      expect(mockAuthTokenRotation.clearRotationKey).not.toHaveBeenCalled();
      expect(mockLoginLogWriter.record).not.toHaveBeenCalled();
    });

    it("Token 重用检测失败时应抛出异常", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(true);
      mockAuthTokenRotation.verifyRotation.mockResolvedValue({
        valid: false,
        reason: "令牌已失效，请重新登录",
      });

      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("令牌已失效");
    });

    it("刷新成功应返回新 accessToken 并返回 refreshToken/csrfToken", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(true);
      mockAuthTokenRotation.verifyRotation.mockResolvedValue({ valid: true });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "new-at",
        refreshToken: "new-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("new-csrf");

      const result = await authService.refresh({
        refreshToken: "rt",
        csrfToken: "csrf",
        csrfHeader: "csrf",
      });

      expect(result).toEqual({
        accessToken: "new-at",
        refreshToken: "new-rt",
        csrfToken: "new-csrf",
        mustChangePassword: false,
      });
      expect(mockAuthSecurity.generateCsrfToken).toHaveBeenCalledWith();
    });

    it("刷新成功时用旧哈希条件更新新 RT", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(true);
      mockAuthTokenRotation.verifyRotation.mockResolvedValue({ valid: true });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "new-at",
        refreshToken: "new-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("new-csrf");

      await authService.refresh({
        refreshToken: "rt",
        csrfToken: "csrf",
        csrfHeader: "csrf",
      });

      expect(mockAuthTokenRotation.verifyRotation).toHaveBeenCalledWith(
        BigInt(1),
        "jti-1",
        "stored-hash",
      );
      expect(mockAuthToken.storeRefreshToken).toHaveBeenCalledWith(
        BigInt(1),
        "new-rt",
        "stored-hash",
      );
      expect(mockAuthTokenRotation.storeRotationJti).toHaveBeenCalledWith(
        BigInt(1),
        "new-rt",
      );
    });
  });

  // ──────────────────────────────────────────────
  // 登出流程
  // ──────────────────────────────────────────────

  describe("changePassword", () => {
    it("原密码正确时应更新密码并清除强制改密标记", async () => {
      mockAuthUser.findCredentialById.mockResolvedValue({
        password: "old-hash",
        status: 1,
      });
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthSecurity.hashPassword.mockResolvedValue("new-hash");

      const result = await authService.changePassword(
        "1",
        "OldPass123",
        "NewPass123",
        "access-token",
      );

      expect(result).toEqual({ success: true });
      expect(mockAuthSecurity.hashPassword).toHaveBeenCalledWith("NewPass123");
      expect(mockAuthUser.updatePassword).toHaveBeenCalledWith(
        BigInt(1),
        "new-hash",
      );
      expect(mockAuthTokenRotation.clearRotationKey).toHaveBeenCalledWith("1");
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
    });

    it("原密码错误时应拒绝", async () => {
      mockAuthUser.findCredentialById.mockResolvedValue({
        password: "old-hash",
        status: 1,
      });
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: false, needsRehash: false });

      await expect(
        authService.changePassword("1", "wrong", "NewPass123"),
      ).rejects.toThrow("原密码不正确");
      expect(mockAuthUser.updatePassword).not.toHaveBeenCalled();
    });

    it("新旧密码相同时应拒绝", async () => {
      await expect(
        authService.changePassword("1", "SamePass123", "SamePass123"),
      ).rejects.toThrow("新密码不能与原密码相同");
    });
  });

  describe("unlockAccount", () => {
    const currentUser = {
      id: "1",
      username: "operator",
      nickname: "操作员",
      userType: 1,
      isAdmin: false,
      deptId: "10",
      roleIds: ["1"],
      status: 1,
    } as any;

    it("应先校验目标可管理，再委托安全服务清理失败计数", async () => {
      const result = await authService.unlockAccount("Admin", currentUser);

      expect(
        mockUserAccess.findManageableUserByUsernameOrThrow,
      ).toHaveBeenCalledWith("Admin", currentUser);
      expect(mockAuthSecurity.unlockAccount).toHaveBeenCalledWith("admin");
      expect(result).toEqual({ success: true, cleared: 2 });
    });

    it("目标校验失败时不应清理失败计数", async () => {
      mockUserAccess.findManageableUserByUsernameOrThrow.mockRejectedValueOnce(
        new ForbiddenException("无权操作超级管理员账号"),
      );

      await expect(
        authService.unlockAccount("admin", currentUser),
      ).rejects.toThrow("无权操作超级管理员账号");
      expect(mockAuthSecurity.unlockAccount).not.toHaveBeenCalled();
    });
  });

  describe("logout", () => {
    it("未携带 RT 时应撤销全部会话并清理 Rotation key", async () => {
      const result = await authService.logout(1);

      expect(result).toEqual({ success: true });
      expect(mockAuthToken.revokeAllSessions).toHaveBeenCalledWith(BigInt(1));
      expect(mockAuthTokenRotation.clearRotationKey).toHaveBeenCalledWith(1);
    });

    it("登出应递增 authVersion 并清除用户状态缓存", async () => {
      await authService.logout(1);

      expect(mockAuthToken.revokeAllSessions).toHaveBeenCalledWith(BigInt(1));
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(1),
        fields: ["status"],
      });
    });

    it("携带 refreshToken 时应按会话撤销并清除 Rotation key", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "session-1",
      });

      await authService.logout(1, undefined, "rt");

      expect(mockAuthToken.revokeSessionIfMatches).toHaveBeenCalledWith(
        BigInt(1),
        "rt",
      );
      expect(mockAuthTokenRotation.clearRotationKey).toHaveBeenCalledWith(1);
    });

    it("旧 RT 已不是当前会话时不得递增 authVersion（防旧 RT 踢人）", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "stale-session",
      });
      mockAuthToken.revokeSessionIfMatches.mockResolvedValue(false);

      const result = await authService.logout(1, undefined, "stale-rt");

      expect(result).toEqual({ success: true });
      expect(mockAuthToken.revokeAllSessions).not.toHaveBeenCalled();
      expect(mockAuthTokenRotation.clearRotationKey).not.toHaveBeenCalled();
    });

    it("未传入 accessToken 时应跳过黑名单操作", async () => {
      const result = await authService.logout(1);

      expect(result).toEqual({ success: true });
      expect(
        mockAuthTokenBlacklist.blacklistAccessToken,
      ).not.toHaveBeenCalled();
    });

    it("传入 accessToken 时应加入黑名单", async () => {
      const result = await authService.logout(1, "some-token");

      expect(result).toEqual({ success: true });
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "some-token",
      );
    });

    it("撤销全部会话失败时应抛出 503 而不是返回成功", async () => {
      mockAuthToken.revokeAllSessions.mockRejectedValueOnce(
        new Error("db down"),
      );

      await expect(authService.logout(1, "some-token")).rejects.toMatchObject({
        status: 503,
        response: {
          code: ERROR_CODES.SERVICE_UNAVAILABLE,
          message: "登出失败，请稍后重试",
        },
      });
      expect(mockAuthTokenRotation.clearRotationKey).not.toHaveBeenCalled();
      expect(
        mockAuthTokenBlacklist.blacklistAccessToken,
      ).not.toHaveBeenCalled();
    });

    it("按 Refresh Token 撤销会话失败时应向上抛出", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "session-1",
      });
      mockAuthToken.revokeSessionIfMatches.mockRejectedValueOnce(
        new Error("db timeout"),
      );

      await expect(
        authService.logoutByRefreshToken("refresh-token"),
      ).rejects.toMatchObject({ status: 503 });
      expect(mockAuthToken.revokeAllSessions).not.toHaveBeenCalled();
      expect(mockAuthTokenRotation.clearRotationKey).not.toHaveBeenCalled();
    });

    it("Access Token 过期时仍可凭 Refresh Token 撤销会话", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "session-1",
        tokenType: "refresh",
      });

      const result = await authService.logoutByRefreshToken("refresh-token");

      expect(result).toEqual({ success: true });
      expect(mockAuthToken.revokeSessionIfMatches).toHaveBeenCalledWith(
        BigInt(1),
        "refresh-token",
      );
      expect(mockAuthTokenRotation.clearRotationKey).toHaveBeenCalledWith(
        "1",
      );
    });

    it("RT 不可用但 AT 仍有效时用 AT 解出 userId 并撤销当前会话", async () => {
      mockAuthToken.verifyRefreshToken.mockImplementation(() => {
        throw new UnauthorizedException("invalid");
      });
      mockAuthToken.verifyAccessToken.mockReturnValue({
        sub: "1",
        authVersion: 2,
      });
      mockAuthUser.findById.mockResolvedValue({ status: 1, authVersion: 2 });

      await authService.logoutByRefreshToken("bad-rt", "access-token");

      expect(mockAuthToken.verifyAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
      expect(mockAuthTokenBlacklist.isAccessTokenBlacklisted).toHaveBeenCalledWith(
        "access-token",
      );
      expect(mockAuthToken.revokeAllSessions).toHaveBeenCalledWith(BigInt(1));
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
    });

    it("已拉黑的旧 AT 不得撤销当前会话，但仍应加入黑名单并返回成功", async () => {
      mockAuthToken.verifyRefreshToken.mockImplementation(() => {
        throw new UnauthorizedException("invalid");
      });
      mockAuthToken.verifyAccessToken.mockReturnValue({
        sub: "1",
        authVersion: 1,
      });
      mockAuthTokenBlacklist.isAccessTokenBlacklisted.mockResolvedValue(true);

      const result = await authService.logoutByRefreshToken(
        "bad-rt",
        "old-access-token",
      );

      expect(result).toEqual({ success: true });
      expect(mockAuthUser.findById).not.toHaveBeenCalled();
      expect(mockAuthToken.revokeAllSessions).not.toHaveBeenCalled();
      expect(mockAuthTokenRotation.clearRotationKey).not.toHaveBeenCalled();
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "old-access-token",
      );
    });

    it("authVersion 已过期的旧 AT 不得撤销当前会话", async () => {
      mockAuthToken.verifyRefreshToken.mockImplementation(() => {
        throw new UnauthorizedException("invalid");
      });
      mockAuthToken.verifyAccessToken.mockReturnValue({
        sub: "1",
        authVersion: 0,
      });
      mockAuthUser.findById.mockResolvedValue({ status: 1, authVersion: 1 });

      const result = await authService.logoutByRefreshToken(
        "bad-rt",
        "old-access-token",
      );

      expect(result).toEqual({ success: true });
      expect(mockAuthToken.revokeAllSessions).not.toHaveBeenCalled();
      expect(mockAuthTokenRotation.clearRotationKey).not.toHaveBeenCalled();
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "old-access-token",
      );
    });

    it.each([
      ["用户已停用", { status: 0, authVersion: 1 }],
      ["用户不存在", null],
    ])("%s时 AT 兜底不得撤销当前会话", async (_name, user) => {
      mockAuthToken.verifyRefreshToken.mockImplementation(() => {
        throw new UnauthorizedException("invalid");
      });
      mockAuthToken.verifyAccessToken.mockReturnValue({
        sub: "1",
        authVersion: 1,
      });
      mockAuthUser.findById.mockResolvedValue(user);

      const result = await authService.logoutByRefreshToken(
        "bad-rt",
        "access-token",
      );

      expect(result).toEqual({ success: true });
      expect(mockAuthToken.revokeAllSessions).not.toHaveBeenCalled();
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
    });

    it("黑名单查询失败时按旧 AT 处理，跳过会话撤销且仍尝试拉黑", async () => {
      mockAuthToken.verifyRefreshToken.mockImplementation(() => {
        throw new UnauthorizedException("invalid");
      });
      mockAuthToken.verifyAccessToken.mockReturnValue({
        sub: "1",
        authVersion: 1,
      });
      mockAuthTokenBlacklist.isAccessTokenBlacklisted.mockRejectedValue(
        new Error("redis down"),
      );

      const result = await authService.logoutByRefreshToken(
        "bad-rt",
        "access-token",
      );

      expect(result).toEqual({ success: true });
      expect(mockAuthUser.findById).not.toHaveBeenCalled();
      expect(mockAuthToken.revokeAllSessions).not.toHaveBeenCalled();
      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
    });

    it("Refresh Token 无效时至少将当前 Access Token 加入黑名单", async () => {
      mockAuthToken.verifyRefreshToken.mockImplementation(() => {
        throw new UnauthorizedException("invalid");
      });

      await authService.logoutByRefreshToken("bad-rt", "access-token");

      expect(mockAuthTokenBlacklist.blacklistAccessToken).toHaveBeenCalledWith(
        "access-token",
      );
      expect(mockAuthToken.clearRefreshToken).not.toHaveBeenCalled();
    });
  });

  // ──────────────────────────────────────────────
  // Token 刷新竞态
  // ──────────────────────────────────────────────

  describe("Token 刷新竞态", () => {
    const mockUser = {
      userId: BigInt(1),
      username: "admin",
      nickname: "A",
      isAdmin: false,
      deptId: null,
      status: 1,
      refreshTokenHash: "stored-hash",
      mustChangePassword: true,
    };

    it("并发刷新时仅一个请求成功，另一个明确返回 401", async () => {
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockResolvedValue(true);
      mockAuthTokenRotation.verifyRotation.mockResolvedValue({ valid: true });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "new-at",
        refreshToken: "new-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("new-csrf");

      let storeCallCount = 0;
      mockAuthToken.storeRefreshToken.mockImplementation(async () => {
        storeCallCount++;
        return { success: storeCallCount === 1 };
      });

      const params = {
        refreshToken: "rt",
        csrfToken: "csrf",
        csrfHeader: "csrf",
      };

      const [result1, result2] = await Promise.allSettled([
        authService.refresh(params),
        authService.refresh(params),
      ]);

      expect(result1.status).toBe("fulfilled");
      expect(result2.status).toBe("rejected");
      if (result2.status === "rejected") {
        expect(result2.reason.message).toContain("刷新令牌已失效");
      }
      // 竞态失败方只应返回 401，不得把刚成功的新会话一并吊销
      expect(mockAuthToken.revokeSessionByHash).not.toHaveBeenCalled();
    });

    it("第一个请求成功后第二个请求应因哈希不匹配而失败", async () => {
      let validateCallCount = 0;
      mockAuthToken.verifyRefreshToken.mockReturnValue({
        sub: "1",
        jti: "jti-1",
        iat: 100,
      });
      mockAuthUser.findById.mockResolvedValue(mockUser);
      mockAuthToken.validateRefreshToken.mockImplementation(async () => {
        validateCallCount++;
        return validateCallCount === 1;
      });
      mockAuthTokenRotation.verifyRotation.mockResolvedValue({ valid: true });
      mockAuthToken.generateTokens.mockResolvedValue({
        accessToken: "new-at",
        refreshToken: "new-rt",
      });
      mockAuthSecurity.generateCsrfToken.mockReturnValue("new-csrf");

      const result1 = await authService.refresh({
        refreshToken: "rt",
        csrfToken: "csrf",
        csrfHeader: "csrf",
      });

      expect(result1.accessToken).toBe("new-at");

      await expect(
        authService.refresh({
          refreshToken: "old-rt",
          csrfToken: "csrf",
          csrfHeader: "csrf",
        }),
      ).rejects.toThrow("刷新令牌无效");
    });
  });

  // ──────────────────────────────────────────────
  // CSRF 验证
  // ──────────────────────────────────────────────

  describe("CSRF 验证", () => {
    it("CSRF cookie 和 header 不匹配时应拒绝刷新", async () => {
      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "token-a",
          csrfHeader: "token-b",
        }),
      ).rejects.toThrow("CSRF 校验失败");
    });

    it("CSRF cookie 为空时应拒绝刷新", async () => {
      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "",
          csrfHeader: "some-token",
        }),
      ).rejects.toThrow("CSRF 校验失败");
    });

    it("CSRF header 为空时应拒绝刷新", async () => {
      await expect(
        authService.refresh({
          refreshToken: "rt",
          csrfToken: "some-token",
          csrfHeader: "",
        }),
      ).rejects.toThrow("CSRF 校验失败");
    });

  });

  // ──────────────────────────────────────────────
  // 当前用户信息
  // ──────────────────────────────────────────────

  describe("getCurrentUser", () => {
    it("应委托给 AuthUserService", async () => {
      const mockResult = {
        id: 1,
        username: "admin",
        nickname: "管理员",
        email: "a@b.com",
        avatar: "",
        roles: ["admin"],
        permissions: ["system:user:list"],
      };
      mockAuthUser.getCurrentUser.mockResolvedValue(mockResult);

      const result = await authService.getCurrentUser(1);

      expect(result).toEqual(mockResult);
      expect(mockAuthUser.getCurrentUser).toHaveBeenCalledWith(1);
    });

    it("用户不存在时应抛出异常", async () => {
      mockAuthUser.getCurrentUser.mockRejectedValue(
        new UnauthorizedException("用户不存在"),
      );

      await expect(authService.getCurrentUser(999)).rejects.toThrow(
        "用户不存在",
      );
    });
  });

  // ──────────────────────────────────────────────
  // 注销账号
  // ──────────────────────────────────────────────

  describe("deleteAccount", () => {
    const activeUser = {
      password: "hashed",
      status: 1,
      isAdmin: false,
    };

    it("密码正确时应匿名化账号、删除角色并清理会话", async () => {
      mockAuthUser.findCredentialById.mockResolvedValue(activeUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });

      const result = await authService.deleteAccount(
        BigInt(7),
        "Passw0rd!",
        "access-token",
      );

      expect(result).toEqual({ success: true });
      expect(mockAuthUser.deleteSelfAccount).toHaveBeenCalledWith(BigInt(7));
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(7),
        fields: ["status", "permissions"],
      });
      expect(mockAuthTokenRotation.clearRotationKey).toHaveBeenCalledWith(
        BigInt(7),
      );
      expect(
        mockAuthTokenBlacklist.blacklistAccessToken,
      ).toHaveBeenCalledWith("access-token");
    });

    it("密码错误时应拒绝且不写库", async () => {
      mockAuthUser.findCredentialById.mockResolvedValue(activeUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: false, needsRehash: false });

      await expect(
        authService.deleteAccount(BigInt(7), "wrong"),
      ).rejects.toThrow("密码不正确");
      expect(mockAuthUser.deleteSelfAccount).not.toHaveBeenCalled();
    });

    it("超级管理员不允许自助注销", async () => {
      mockAuthUser.findCredentialById.mockResolvedValue({
        ...activeUser,
        isAdmin: true,
      });

      await expect(
        authService.deleteAccount(BigInt(1), "Passw0rd!"),
      ).rejects.toThrow("超级管理员账号不能注销");
      expect(mockAuthSecurity.verifyPassword).not.toHaveBeenCalled();
    });

    it("并发注销导致命中行数为 0 时应报错", async () => {
      mockAuthUser.findCredentialById.mockResolvedValue(activeUser);
      mockAuthSecurity.verifyPassword.mockResolvedValue({ valid: true, needsRehash: false });
      mockAuthUser.deleteSelfAccount.mockResolvedValue(false);

      await expect(
        authService.deleteAccount(BigInt(7), "Passw0rd!"),
      ).rejects.toThrow("用户不存在");
    });
  });

  // ──────────────────────────────────────────────
  // 个人数据导出
  // ──────────────────────────────────────────────

  describe("exportAccountData", () => {
    it("应委托给 AuthUserService 并透传结果", async () => {
      const exported = { formatVersion: 1 } as any;
      mockAuthUser.exportAccountData.mockResolvedValue(exported);

      const result = await authService.exportAccountData("7");

      expect(mockAuthUser.exportAccountData).toHaveBeenCalledWith(BigInt(7));
      expect(result).toBe(exported);
    });
  });
});

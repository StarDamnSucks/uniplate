/**
 * @file 认证用户服务测试
 *
 * 覆盖用户查询、凭据更新、自助注销与个人数据导出。
 */

import { AuthUserService } from "../auth-user.service";

const prisma = {
  $transaction: vi.fn(),
  sysUser: {
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  sysUserRole: {
    findMany: vi.fn(),
  },
  sysDept: {
    findFirst: vi.fn(),
  },
  sysLoginInfo: {
    findMany: vi.fn(),
  },
  sysLoginInfoArchive: {
    findMany: vi.fn(),
  },
  sysOperationLog: {
    findMany: vi.fn(),
  },
  sysOperationLogArchive: {
    findMany: vi.fn(),
  },
  sysRole: {
    findMany: vi.fn(),
  },
  sysRoleMenu: {
    findMany: vi.fn(),
  },
  sysMenu: {
    findMany: vi.fn(),
  },
};

const userRole = {
  removeByUserIds: vi.fn(),
};

describe("AuthUserService.updateLoginInfo", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
  });

  it("应记录登录 IP 与时间", async () => {
    prisma.sysUser.update.mockResolvedValue({});

    await service.updateLoginInfo(BigInt(1), "203.0.113.10");

    const args = prisma.sysUser.update.mock.calls[0]?.[0];
    expect(args.where).toEqual({ userId: BigInt(1) });
    expect(args.data.loginIp).toBe("203.0.113.10");
    expect(args.data.loginDate).toBeInstanceOf(Date);
  });
});

describe("AuthUserService.getCurrentUser", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
  });

  it("应同时返回角色 key 与角色名称", async () => {
    prisma.sysUser.findFirst.mockResolvedValue({
      userId: BigInt(2),
      username: "tester",
      nickname: "测试用户",
      email: "tester@example.com",
      avatar: "",
      isAdmin: false,
      status: 1,
      deptId: BigInt(1),
    });
    prisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
    prisma.sysRole.findMany.mockResolvedValue([
      { roleKey: "common", roleName: "普通角色" },
    ]);
    prisma.sysRoleMenu.findMany.mockResolvedValue([{ menuId: BigInt(2) }]);
    prisma.sysMenu.findMany.mockResolvedValue([
      { permission: "system:user:list" },
    ]);

    const result = await service.getCurrentUser(2);

    expect(result.roles).toEqual(["common"]);
    expect(result.roleNames).toEqual(["普通角色"]);
    expect(result.permissions).toEqual(["system:user:list"]);
  });

  it("应只统计启用且未删除的角色", async () => {
    prisma.sysUser.findFirst.mockResolvedValue({
      userId: BigInt(2),
      username: "tester",
      nickname: "测试用户",
      email: "",
      avatar: "",
      isAdmin: false,
      status: 1,
      deptId: null,
    });
    prisma.sysUserRole.findMany.mockResolvedValue([]);
    prisma.sysRoleMenu.findMany.mockResolvedValue([]);

    await service.getCurrentUser(2);

    expect(prisma.sysUserRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: BigInt(2),
          role: { status: 1, deletedAt: null },
        },
      }),
    );
  });
});

describe("AuthUserService.getUserRoleIds", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
  });

  it("应返回字符串角色 ID 并保留 BigInt 精度", async () => {
    prisma.sysUserRole.findMany.mockResolvedValue([
      { roleId: BigInt("9007199254740993") },
    ]);

    const result = await service.getUserRoleIds(BigInt(1));

    expect(result).toEqual(["9007199254740993"]);
  });
});

describe("AuthUserService.updatePassword", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
  });

  it("应更新密码并撤销全部会话", async () => {
    prisma.sysUser.update.mockResolvedValue({});

    await service.updatePassword(BigInt(1), "new-hash");

    expect(prisma.sysUser.update).toHaveBeenCalledWith({
      where: { userId: BigInt(1) },
      data: {
        password: "new-hash",
        mustChangePassword: false,
        refreshTokenHash: null,
        authVersion: { increment: 1 },
      },
    });
  });
});

describe("AuthUserService.upgradePasswordHash", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
  });

  it("应以旧哈希为条件替换，避免覆盖并发更新", async () => {
    prisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.upgradePasswordHash(BigInt(1), "old-hash", "new-hash"),
    ).resolves.toBe(true);

    expect(prisma.sysUser.updateMany).toHaveBeenCalledWith({
      where: { userId: BigInt(1), password: "old-hash" },
      data: { password: "new-hash" },
    });
  });

  it("旧哈希已被替换时应返回 false", async () => {
    prisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.upgradePasswordHash(BigInt(1), "stale", "new-hash"),
    ).resolves.toBe(false);
  });
});

describe("AuthUserService.deleteSelfAccount", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
    prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
    userRole.removeByUserIds.mockResolvedValue(1);
  });

  it("应在事务内匿名化账号并删除角色关联", async () => {
    prisma.sysUser.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.deleteSelfAccount(BigInt(7))).resolves.toBe(true);

    expect(prisma.sysUser.updateMany).toHaveBeenCalledWith({
      where: { userId: BigInt(7) },
      data: expect.objectContaining({
        username: expect.stringMatching(/^deleted_user_7_[0-9a-f]{12}$/),
        nickname: "已注销用户",
        email: null,
        phoneNumber: null,
        password: "",
        refreshTokenHash: null,
        authVersion: { increment: 1 },
        deletedAt: expect.any(Date),
      }),
    });
    expect(userRole.removeByUserIds).toHaveBeenCalledWith(prisma, [BigInt(7)]);
  });

  it("命中行数为 0（并发注销）时返回 false 且不删除角色", async () => {
    prisma.sysUser.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.deleteSelfAccount(BigInt(7))).resolves.toBe(false);

    expect(userRole.removeByUserIds).not.toHaveBeenCalled();
  });
});

describe("AuthUserService.exportAccountData", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any, userRole as any);
    vi.clearAllMocks();
    prisma.sysUser.findFirst.mockResolvedValue({
      userId: BigInt(7),
      username: "tester",
      nickname: "测试员",
      email: "t@example.com",
      phoneNumber: null,
      avatar: null,
      status: 1,
      deptId: BigInt(3),
      loginIp: "127.0.0.1",
      loginDate: new Date("2026-01-02T03:04:05.000Z"),
      createTime: new Date("2025-01-01T00:00:00.000Z"),
      updateTime: new Date("2026-01-01T00:00:00.000Z"),
      remark: null,
    });
    prisma.sysUserRole.findMany.mockResolvedValue([
      {
        role: { roleId: BigInt(5), roleKey: "ops", roleName: "运维" },
      },
    ]);
    prisma.sysDept.findFirst.mockResolvedValue({
      deptId: BigInt(3),
      deptName: "研发部",
    });
    prisma.sysLoginInfo.findMany.mockResolvedValue([
      {
        loginTime: new Date("2026-01-02T03:04:05.000Z"),
        ipAddress: "127.0.0.1",
        loginLocation: "内网",
        browser: "Chrome",
        operationSystem: "macOS",
        status: 1,
        msg: "登录成功",
      },
    ]);
    prisma.sysLoginInfoArchive.findMany.mockResolvedValue([
      {
        loginTime: new Date("2025-12-01T00:00:00.000Z"),
        ipAddress: "10.0.0.1",
        loginLocation: "内网",
        browser: "Safari",
        operationSystem: "macOS",
        status: 0,
        msg: "密码错误",
      },
    ]);
    prisma.sysOperationLog.findMany.mockResolvedValue([]);
    prisma.sysOperationLogArchive.findMany.mockResolvedValue([]);
  });

  it("应汇总账号、角色与在线/归档日志并标记 archived", async () => {
    const result = await service.exportAccountData(BigInt(7));

    expect(result.account).toEqual(
      expect.objectContaining({
        id: "7",
        username: "tester",
        deptId: "3",
        deptName: "研发部",
        loginDate: "2026-01-02T03:04:05.000Z",
      }),
    );
    expect(result.roles).toEqual([{ id: "5", key: "ops", name: "运维" }]);
    expect(result.loginHistory).toHaveLength(2);
    expect(result.loginHistory[0]).toEqual(
      expect.objectContaining({ ipAddress: "127.0.0.1", archived: false }),
    );
    expect(result.loginHistory[1]).toEqual(
      expect.objectContaining({ ipAddress: "10.0.0.1", archived: true }),
    );
    // 不导出密码哈希 / Refresh Token 等凭据
    expect(JSON.stringify(result)).not.toContain("password");
    expect(JSON.stringify(result)).not.toContain("refreshToken");
  });

  it("用户不存在时应抛出异常", async () => {
    prisma.sysUser.findFirst.mockResolvedValue(null);

    await expect(service.exportAccountData(BigInt(999))).rejects.toThrow(
      "用户不存在",
    );
  });
});

/**
 * @file 认证用户查询服务测试
 *
 * 重点验证 /auth/me 返回角色名称（roleNames），供首页展示，
 * 同时保留 roleKey 列表以兼容现有调用方。
 */

import { AuthUserService } from "../auth-user.service";

const prisma = {
  sysUser: {
    findFirst: vi.fn(),
    update: vi.fn(),
  },
  sysUserRole: {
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

describe("AuthUserService.updateLoginInfo", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any);
    vi.clearAllMocks();
  });

  it("应记录登录 IP 与时间", async () => {
    prisma.sysUser.update.mockResolvedValue({});

    await service.updateLoginInfo(BigInt(1), "203.0.113.10");

    const args = prisma.sysUser.update.mock.calls[0][0];
    expect(args.where).toEqual({ userId: BigInt(1) });
    expect(args.data.loginIp).toBe("203.0.113.10");
    expect(args.data.loginDate).toBeInstanceOf(Date);
  });
});

describe("AuthUserService.getCurrentUser", () => {
  let service: AuthUserService;

  beforeEach(() => {
    service = new AuthUserService(prisma as any);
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
    service = new AuthUserService(prisma as any);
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

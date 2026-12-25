/**
 * @file 用户管理服务单元测试
 *
 * 测试 SysUserService 的业务逻辑：
 * - 用户列表查询（按用户名、状态、邮箱筛选）
 * - 创建用户（密码自动哈希）
 * - 更新用户
 * - 逻辑删除用户
 */

import type { CurrentUser } from "@uniplate/server-core";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { SysUserService } from "../sys-user.service";
import { UserAuthzService } from "../user-authz.service";
import { UserQueryService } from "../user-query.service";
import { UserWriteService } from "../user-write.service";

/** 超管操作者 */
const adminUser: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "Admin",
  userType: "admin",
  isAdmin: true,
  roleIds: ["1"],
  deptId: "1",
  status: 1,
};

/** 另一个超管操作者（用于避免自我删除） */
const otherAdminUser: CurrentUser = { ...adminUser, id: "99" };

/** 非超管操作者（仅本部门） */
const scopedUser: CurrentUser = {
  id: "42",
  username: "manager",
  nickname: "Manager",
  userType: "admin",
  isAdmin: false,
  roleIds: ["2"],
  deptId: "10",
  status: 1,
};

// 模拟 PrismaService
const mockPrisma = {
  sysUser: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  sysUserRole: {
    findMany: vi.fn(),
    create: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
  },
  sysRole: {
    findUnique: vi.fn(),
    findMany: vi.fn(),
    count: vi.fn(),
  },
  sysRoleDept: {
    findMany: vi.fn(),
  },
  sysDept: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
  },
  $transaction: vi.fn(),
};

const mockCacheHelper = {
  getOrSet: vi.fn(async (_key: string, factory: () => Promise<any>) =>
    factory(),
  ),
  getOrSetVersioned: vi.fn(
    async (_key: string, _versionKey: string, factory: () => Promise<any>) =>
      factory(),
  ),
  invalidate: vi.fn(),
  invalidateFor: vi.fn(),
  clearUserPermissionCache: vi.fn(),
  clearUserPermissionCaches: vi.fn(),
  clearUserStatusCache: vi.fn(),
  clearUserStatusCaches: vi.fn(),
  clearAllPermissionCache: vi.fn(),
};

const mockSensitiveAudit = {
  record: vi.fn().mockResolvedValue(undefined),
};

const mockUserRoleService = {
  assignRoles: vi.fn().mockResolvedValue(undefined),
  removeByUserIds: vi.fn().mockResolvedValue(0),
  validateRoleIds: vi.fn().mockResolvedValue(undefined),
};

const mockPasswordHasher = {
  hash: vi.fn().mockResolvedValue("hashed-password"),
  verify: vi.fn(),
  verifyDummy: vi.fn(),
};

describe("SysUserService", () => {
  let service: SysUserService;

  /** 默认 $transaction mock: 执行回调并传入 mockTx */
  const defaultTx = {
    $queryRaw: vi.fn().mockResolvedValue([{ dept_id: BigInt(10) }]),
    sysUser: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn(),
      findFirst: vi.fn().mockResolvedValue({ userId: BigInt(1) }),
    },
    sysUserRole: {
      create: vi.fn(),
      createMany: vi.fn(),
      deleteMany: vi.fn(),
      findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
    },
    sysRole: { count: vi.fn() },
  };

  beforeEach(() => {
    const authz = new UserAuthzService(
      mockPrisma as any,
      mockCacheHelper as any,
    );
    service = new SysUserService(
      new UserQueryService(
        mockPrisma as any,
        mockCacheHelper as any,
        mockSensitiveAudit as any,
      ),
      new UserWriteService(
        mockPrisma as any,
        mockCacheHelper as any,
        mockUserRoleService as any,
        authz,
        mockPasswordHasher as any,
      ),
    );
    vi.clearAllMocks();
    // 默认 $transaction 执行回调
    mockPrisma.$transaction.mockImplementation(async (fn: any) =>
      fn(defaultTx),
    );
    // 默认 sysUserRole.findMany 返回空数组
    mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
    // 默认部门存在且启用（assignDept 会先做存在性/状态校验）
    mockPrisma.sysDept.findUnique.mockResolvedValue({ status: 1 });
  });

  describe("list", () => {
    it("应使用 userId 作为稳定排序", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list({}, adminUser);

      const callArgs = mockPrisma.sysUser.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { createTime: "desc" },
        { userId: "desc" },
      ]);
    });

    it("应按白名单字段排序并追加稳定排序键", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list(
        { sortField: "username", sortOrder: "desc" },
        adminUser,
      );

      const callArgs = mockPrisma.sysUser.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { username: "desc" },
        { userId: "desc" },
      ]);
    });

    it("白名单外排序字段应返回 400", async () => {
      await expect(
        service.list({ sortField: "password" }, adminUser),
      ).rejects.toThrow("不支持的排序字段：password");
    });

    it("应返回用户列表", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: 1, username: "admin" },
      ]);
      mockPrisma.sysUser.count.mockResolvedValue(1);

      const result = await service.list({}, adminUser);

      expect(mockPrisma.sysUser.findMany).toHaveBeenCalled();
      expect(result.rows).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it("应扁平化部门并附加角色信息", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        {
          userId: 1n,
          username: "admin",
          deptId: 10n,
          dept: { deptName: "研发部" },
        },
      ]);
      mockPrisma.sysUser.count.mockResolvedValue(1);
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { userId: 1n, role: { roleId: 2n, roleName: "管理员" } },
      ]);

      const [row] = (await service.list({}, adminUser)).rows;

      expect(row).toMatchObject({
        username: "admin",
        deptId: 10n,
        deptName: "研发部",
        roleIds: ["2"],
        roles: [{ roleId: "2", roleName: "管理员" }],
      });
      expect(row).not.toHaveProperty("dept");
    });

    it("应支持按用户名筛选", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list({ username: "admin" }, adminUser);

      const callArgs = mockPrisma.sysUser.findMany.mock.calls[0]?.[0];
      // username 是 citext，必须查生成列 username_search 才能命中 trgm 索引
      expect(callArgs.where.usernameSearch).toEqual({
        contains: "admin",
        mode: "insensitive",
      });
    });

    it("应支持按关键字同时匹配用户名或昵称", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list({ keyword: "管理员" }, adminUser);

      const callArgs = mockPrisma.sysUser.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.OR).toEqual([
        {
          usernameSearch: { contains: "管理员", mode: "insensitive" },
        },
        {
          nickname: { contains: "管理员", mode: "insensitive" },
        },
      ]);
    });

    it("应支持按状态筛选", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list({ status: 1 }, adminUser);

      const callArgs = mockPrisma.sysUser.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.status).toBe(1);
    });

    it("应支持按邮箱筛选", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list({ email: "test@example.com" }, adminUser);

      const callArgs = mockPrisma.sysUser.findMany.mock.calls[0]?.[0];
      expect(callArgs.where.email).toEqual({
        contains: "test@example.com",
        mode: "insensitive",
      });
    });

    it("有 roleIds 时应应用数据权限过滤", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: 1n }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: 1n, dataScope: 5 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await service.list(
        {},
        {
          id: "1",
          username: "admin",
          nickname: "Admin",
          userType: "admin",
          isAdmin: false,
          roleIds: ["1"],
          deptId: "10",
          status: 1,
        },
      );

      expect(mockPrisma.sysRole.findMany).toHaveBeenCalled();
    });
  });

  describe("create", () => {
    it("创建用户时密码应自动哈希", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed-password");
      defaultTx.sysUser.create.mockResolvedValue({ userId: BigInt(1) });

      await service.create(
        {
          username: "test",
          nickname: "Test",
          password: "password123",
        },
        adminUser,
      );

      expect(mockPasswordHasher.hash).toHaveBeenCalledWith("password123");
      expect(defaultTx.sysUser.create).toHaveBeenCalled();
    });

    it("显式要求首次改密时应写入 mustChangePassword", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed");
      defaultTx.sysUser.create.mockResolvedValue({ userId: BigInt(1) });

      await service.create(
        {
          username: "new",
          nickname: "New",
          password: "pass123",
          mustChangePassword: true,
        },
        adminUser,
      );

      const callArgs = defaultTx.sysUser.create.mock.calls[0]?.[0];
      expect(callArgs.data.mustChangePassword).toBe(true);
    });

    it("创建停用用户时应保留 status=0", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed");
      defaultTx.sysUser.create.mockResolvedValue({ userId: BigInt(1) });

      await service.create(
        {
          username: "disabled",
          nickname: "Disabled",
          password: "pass123",
          status: 0,
        },
        adminUser,
      );

      const callArgs = defaultTx.sysUser.create.mock.calls[0]?.[0];
      expect(callArgs.data.status).toBe(0);
    });

    it("指定 roleIds 时应委托 UserRoleService 分配角色", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed");
      defaultTx.sysUser.create.mockResolvedValue({ userId: BigInt(1) });

      await service.create(
        {
          username: "test",
          nickname: "Test",
          password: "pass123",
          roleIds: ["1", "2"],
        },
        adminUser,
      );

      expect(mockUserRoleService.assignRoles).toHaveBeenCalledWith(
        defaultTx,
        BigInt(1),
        ["1", "2"],
      );
    });

    it("部分角色不存在时应抛出 BadRequestException", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed");
      defaultTx.sysUser.create.mockResolvedValue({ userId: BigInt(1) });
      const { BadRequestException } = await import("@nestjs/common");
      mockUserRoleService.assignRoles.mockRejectedValueOnce(
        new BadRequestException("部分角色不存在"),
      );

      await expect(
        service.create(
          {
            username: "test",
            nickname: "Test",
            password: "pass123",
            roleIds: ["1", "999"],
          },
          adminUser,
        ),
      ).rejects.toThrow("部分角色不存在");
    });

    it("用户名重复时应抛出 ConflictException", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed");
      defaultTx.sysUser.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint"), { code: "P2002" }),
      );

      await expect(
        service.create(
          {
            username: "admin",
            nickname: "Test",
            password: "pass123",
          },
          adminUser,
        ),
      ).rejects.toThrow("用户名已存在");
    });

    it("角色关联主键冲突时不应误报为用户名已存在", async () => {
      mockPasswordHasher.hash.mockResolvedValue("hashed");
      // 并发分配角色时 sys_user_role 联合主键冲突
      defaultTx.sysUser.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint"), {
          code: "P2002",
          meta: { target: ["userId", "roleId"] },
        }),
      );

      await expect(
        service.create(
          {
            username: "admin",
            nickname: "Test",
            password: "pass123",
            roleIds: ["1"],
          },
          adminUser,
        ),
      ).rejects.toThrow("角色分配冲突，请重试");
    });
  });

  describe("resetPassword", () => {
    it("应哈希新密码、撤销会话并强制下次改密", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
      });
      mockPasswordHasher.hash.mockResolvedValue("new-hashed");

      const result = await service.resetPassword(
        BigInt(2),
        { password: "Newpass123" },
        adminUser,
      );

      expect(mockPasswordHasher.hash).toHaveBeenCalledWith("Newpass123");
      expect(defaultTx.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(2) },
        data: {
          password: "new-hashed",
          refreshTokenHash: null,
          mustChangePassword: true,
          authVersion: { increment: 1 },
        },
      });
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(2),
        fields: ["status"],
      });
      expect(result).toEqual({ success: true });
    });

    it("权限判断查找用户时只投影必要字段", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(2),
        username: "operator",
        isAdmin: false,
        status: 1,
        deptId: null,
      });
      mockPasswordHasher.hash.mockResolvedValue("new-hashed");

      await service.resetPassword(
        BigInt(2),
        { password: "Newpass123" },
        adminUser,
      );

      expect(mockPrisma.sysUser.findUnique).toHaveBeenCalledWith({
        where: { userId: BigInt(2) },
        select: {
          userId: true,
          username: true,
          isAdmin: true,
          status: true,
          deptId: true,
        },
      });
    });

    it("并发删除或移出数据范围导致命中行数为 0 时应返回 404", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
      });
      defaultTx.sysUser.updateMany.mockResolvedValueOnce({ count: 0 });
      mockPasswordHasher.hash.mockResolvedValue("new-hashed");

      await expect(
        service.resetPassword(
          BigInt(2),
          { password: "Newpass123" },
          adminUser,
        ),
      ).rejects.toThrow("用户不存在或无权操作");
    });

    it("不能通过重置接口修改自己的密码", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(1),
        isAdmin: true,
      });

      await expect(
        service.resetPassword(BigInt(1), { password: "Newpass123" }, adminUser),
      ).rejects.toThrow("请通过修改密码接口");
      expect(defaultTx.sysUser.updateMany).not.toHaveBeenCalled();
    });

    it("非超管不能重置数据范围外用户的密码", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);

      await expect(
        service.resetPassword(BigInt(99), { password: "Newpass123" }, scopedUser),
      ).rejects.toThrow("不存在或无权操作");
      expect(mockPasswordHasher.hash).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    it("不更新密码时不应进行哈希处理", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(1) });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(1) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(1), { nickname: "New Name" }, adminUser);

      const callArgs = mockTx.sysUser.updateMany.mock.calls[0]?.[0];
      expect(callArgs.data.nickname).toBe("New Name");
      expect(callArgs.data.password).toBeUndefined();
    });

    it("更新用户不应接受密码字段（由独立重置接口处理）", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(1) });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(1) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(1), { nickname: "New Name" }, adminUser);

      expect(mockPasswordHasher.hash).not.toHaveBeenCalled();
      const callArgs = mockTx.sysUser.updateMany.mock.calls[0]?.[0];
      expect(callArgs.data.password).toBeUndefined();
    });

    it("仅修改用户名大小写时不应误报重复", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(1),
        username: "Admin",
      });
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(1) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(1), { username: "admin" }, adminUser);

      expect(mockPrisma.sysUser.findFirst).toHaveBeenCalledWith({
        where: { username: "admin", userId: { not: BigInt(1) } },
        select: { userId: true },
      });
      expect(mockTx.sysUser.updateMany).toHaveBeenCalled();
    });

    it("部门变更时应清除数据权限缓存", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(2) });
      const mockTx = {
        $queryRaw: vi.fn().mockResolvedValue([{ dept_id: BigInt(10) }]),
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(2) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(2), { deptId: "10" }, adminUser);

      const callArgs = mockTx.sysUser.updateMany.mock.calls[0]?.[0];
      expect(callArgs.data.authVersion).toEqual({ increment: 1 });
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(2),
        fields: ["permissions", "status"],
      });
    });

    it("事务内发现部门已软删时应拒绝写入", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(2),
        deptId: null,
      });
      const mockTx = {
        $queryRaw: vi.fn().mockResolvedValue([]),
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn(),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.update(BigInt(2), { deptId: "10" }, adminUser),
      ).rejects.toThrow("部门不存在或已停用");
      expect(mockTx.sysUser.updateMany).not.toHaveBeenCalled();
    });

    it("停用用户时应撤销 Refresh Token", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(2) });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(2) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(2), { status: 0 }, adminUser);

      const callArgs = mockTx.sysUser.updateMany.mock.calls[0]?.[0];
      expect(callArgs.data.status).toBe(0);
      expect(callArgs.data.refreshTokenHash).toBeNull();
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(2),
        fields: ["status"],
      });
    });

    it("不允许通过更新接口停用当前登录用户", async () => {
      await expect(
        service.update(BigInt(1), { status: 0 }, adminUser),
      ).rejects.toThrow("不能停用当前登录用户");
    });

    it("用户不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue(null);
      await expect(
        service.update(BigInt(999), { nickname: "test" }, adminUser),
      ).rejects.toThrow("不存在");
    });

    it("检查后被并发删除或移出数据范围时事务内命中 0 行应拒绝写入", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(2) });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          findFirst: vi.fn(),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.update(BigInt(2), { nickname: "hacked" }, adminUser),
      ).rejects.toThrow("用户不存在或无权操作");

      // 命中 0 行时必须整体失败：不能继续分配角色或清理缓存
      expect(mockUserRoleService.assignRoles).not.toHaveBeenCalled();
      expect(mockCacheHelper.invalidateFor).not.toHaveBeenCalled();
    });

    it("指定 roleIds 时应委托 UserRoleService 分配角色", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(1) });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(1) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
        sysRole: { count: vi.fn() },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(1), { roleIds: ["10", "20"] }, adminUser);

      expect(mockUserRoleService.assignRoles).toHaveBeenCalledWith(
        mockTx,
        BigInt(1),
        ["10", "20"],
      );
    });
  });

  describe("batchRemove", () => {
    it("应批量逻辑删除用户并清理角色关联", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
        { userId: BigInt(3), isAdmin: false },
      ]);
      const mockTx = {
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      const result = await service.batchRemove({ ids: ["2", "3"] }, adminUser);

      expect(result).toEqual({ count: 2 });
      expect(mockUserRoleService.removeByUserIds).toHaveBeenCalledWith(
        mockTx,
        [BigInt(2), BigInt(3)],
      );
      // 用户名需要逐行随机生成，因此每行一条 updateMany
      expect(mockTx.sysUser.updateMany).toHaveBeenCalledTimes(2);
      expect(mockTx.sysUser.updateMany).toHaveBeenNthCalledWith(1, {
        where: { userId: BigInt(2) },
        data: expect.objectContaining({
          username: expect.stringMatching(/^deleted_user_2_[0-9a-f]{12}$/),
          nickname: "已注销用户",
          email: null,
          phoneNumber: null,
          loginIp: null,
          password: "",
          status: 0,
          deletedAt: expect.any(Date),
          refreshTokenHash: null,
          authVersion: { increment: 1 },
        }),
      });
      expect(mockTx.sysUser.updateMany).toHaveBeenNthCalledWith(2, {
        where: { userId: BigInt(3) },
        data: expect.objectContaining({
          username: expect.stringMatching(/^deleted_user_3_[0-9a-f]{12}$/),
        }),
      });
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        ids: ["2", "3"],
        fields: ["permissions", "status"],
      });
      // 批量事务必须显式设置超时，避免满批量时落入 Prisma 默认 5s 的 P2028
      expect(mockPrisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 10_000 },
      );
    });

    it("满批量 100 个用户应在带超时的事务内完成", async () => {
      const ids = Array.from({ length: 100 }, (_, index) =>
        String(index + 2),
      );
      mockPrisma.sysUser.findMany.mockResolvedValue(
        ids.map((id) => ({ userId: BigInt(id), isAdmin: false })),
      );
      const mockTx = {
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      const result = await service.batchRemove({ ids }, adminUser);

      expect(result).toEqual({ count: 100 });
      expect(mockTx.sysUser.updateMany).toHaveBeenCalledTimes(100);
      expect(mockPrisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 10_000 },
      );
    });

    it("包含当前登录用户时应拒绝", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(1), isAdmin: true },
      ]);
      await expect(
        service.batchRemove({ ids: ["1"] }, adminUser),
      ).rejects.toThrow("不能删除当前登录用户");
    });

    it("包含超级管理员时应拒绝", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: true },
      ]);
      await expect(
        service.batchRemove({ ids: ["2"] }, adminUser),
      ).rejects.toThrow("超级管理员账号不允许删除");
    });

    it("部分用户不存在时应返回 404", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
      ]);
      await expect(
        service.batchRemove({ ids: ["2", "999"] }, adminUser),
      ).rejects.toThrow("部分用户不存在");
    });

    it("并发删除导致命中行数为 0 时应返回 404", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
      ]);
      const mockTx = {
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.batchRemove({ ids: ["2"] }, adminUser),
      ).rejects.toThrow("部分用户不存在");
    });

    it("非超管批量删除时事务内写入应复用数据范围谓词", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
        { userId: BigInt(3), isAdmin: false },
      ]);
      // 数据范围解析与角色层级校验共用 sysUserRole.findMany：
      // 操作者（42）拥有角色 2，目标用户没有角色
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint | { in: bigint[] } } }) => {
          if (args?.where?.userId === BigInt(42)) {
            return [{ roleId: BigInt(2) }];
          }
          return [];
        },
      );
      // 角色 2 为「本部门数据权限」，操作者部门为 10
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 3 },
      ]);
      const mockTx = {
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([]),
          deleteMany: vi.fn().mockResolvedValue({}),
        },
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.batchRemove({ ids: ["2", "3"] }, scopedUser);

      // 写入谓词必须与前置读检查一致：目标 id + 数据范围（本部门 10）
      expect(mockTx.sysUser.updateMany).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          where: { userId: BigInt(2), deptId: { in: [BigInt(10)] } },
        }),
      );
      expect(mockTx.sysUser.updateMany).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          where: { userId: BigInt(3), deptId: { in: [BigInt(10)] } },
        }),
      );
    });

    it("写入命中行数不足时应整批回滚且不清理角色关联", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
        { userId: BigInt(3), isAdmin: false },
      ]);
      // 第二个目标在检查后被移出数据范围/并发删除，命中 0 行
      const mockTx = {
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysUser: {
          updateMany: vi
            .fn()
            .mockResolvedValueOnce({ count: 1 })
            .mockResolvedValueOnce({ count: 0 }),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.batchRemove({ ids: ["2", "3"] }, adminUser),
      ).rejects.toThrow("部分用户不存在");
      expect(mockUserRoleService.removeByUserIds).not.toHaveBeenCalled();
      expect(mockCacheHelper.invalidateFor).not.toHaveBeenCalled();
    });
  });

  describe("batchUpdateStatus", () => {
    /** 构造事务内的 tx mock，并让 $transaction 直接执行回调 */
    function mockStatusTx(count: number) {
      const tx = {
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));
      return tx;
    }

    it("批量停用应撤销 Refresh Token", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2) },
        { userId: BigInt(3) },
      ]);
      const tx = mockStatusTx(2);

      const result = await service.batchUpdateStatus(
        { ids: ["2", "3"], status: 0 },
        adminUser,
      );

      expect(result).toEqual({ count: 2 });
      // 写入必须发生在事务内，命中行数不足时才能整体回滚
      expect(tx.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: { in: [BigInt(2), BigInt(3)] } },
        data: {
          status: 0,
          refreshTokenHash: null,
          authVersion: { increment: 1 },
        },
      });
      expect(mockPrisma.sysUser.updateMany).not.toHaveBeenCalled();
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        ids: ["2", "3"],
        fields: ["status"],
      });
    });

    it("批量启用不应修改 Refresh Token", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([{ userId: BigInt(2) }]);
      const tx = mockStatusTx(1);

      await service.batchUpdateStatus({ ids: ["2"], status: 1 }, adminUser);

      expect(tx.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: { in: [BigInt(2)] } },
        data: { status: 1 },
      });
    });

    it("停用当前登录用户时应拒绝", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([{ userId: BigInt(1) }]);
      await expect(
        service.batchUpdateStatus({ ids: ["1"], status: 0 }, adminUser),
      ).rejects.toThrow("不能停用当前登录用户");
    });

    it("并发删除导致命中行数不足时应报 404 且不写缓存", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2) },
        { userId: BigInt(3) },
      ]);
      // 第二个目标在检查后被并发删除/移出数据范围，只命中一行
      const tx = mockStatusTx(1);

      await expect(
        service.batchUpdateStatus({ ids: ["2", "3"], status: 1 }, adminUser),
      ).rejects.toThrow("部分用户不存在或无权操作");

      // 异常必须抛在事务回调内，由事务整体回滚；缓存也不能被清理
      expect(tx.sysUser.updateMany).toHaveBeenCalledTimes(1);
      expect(mockCacheHelper.invalidateFor).not.toHaveBeenCalled();
    });

    it("批量状态事务应显式设置 timeout", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([{ userId: BigInt(2) }]);
      mockStatusTx(1);

      await service.batchUpdateStatus({ ids: ["2"], status: 1 }, adminUser);

      expect(mockPrisma.$transaction).toHaveBeenCalledWith(
        expect.any(Function),
        { timeout: 30_000, maxWait: 10_000 },
      );
    });
  });

  describe("remove", () => {
    it("应逻辑删除用户", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(1) });
      const mockTx = {
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.remove(BigInt(1), otherAdminUser);

      expect(mockUserRoleService.removeByUserIds).toHaveBeenCalledWith(
        mockTx,
        [BigInt(1)],
      );
      expect(mockTx.sysUser.updateMany).toHaveBeenCalledWith({
        where: { userId: BigInt(1) },
        data: expect.objectContaining({
          username: expect.stringMatching(/^deleted_user_1_[0-9a-f]{12}$/),
          nickname: "已注销用户",
          email: null,
          phoneNumber: null,
          avatar: "",
          loginIp: null,
          password: "",
          status: 0,
          deletedAt: expect.any(Date),
          refreshTokenHash: null,
          authVersion: { increment: 1 },
        }),
      });
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(1),
        fields: ["permissions"],
      });
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "user",
        id: BigInt(1),
        fields: ["status"],
      });
    });

    it("应先锁定用户行再删除角色关联（与 update 统一加锁顺序）", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(1) });
      const order: string[] = [];
      const mockTx = {
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysUser: {
          updateMany: vi.fn(async () => {
            order.push("user");
            return { count: 1 };
          }),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));
      mockUserRoleService.removeByUserIds.mockImplementationOnce(async () => {
        order.push("roles");
        return 0;
      });

      await service.remove(BigInt(1), otherAdminUser);

      expect(order).toEqual(["user", "roles"]);
    });

    it("并发删除导致命中行数为 0 时应返回 404", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({ userId: BigInt(1) });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        },
        sysUserRole: { deleteMany: vi.fn().mockResolvedValue({}) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(service.remove(BigInt(1), otherAdminUser)).rejects.toThrow(
        "用户不存在",
      );
    });

    it("用户不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue(null);
      await expect(service.remove(BigInt(999), adminUser)).rejects.toThrow(
        "不存在",
      );
    });
  });

  describe("写操作授权", () => {
    beforeEach(() => {
      // 非超管：解析 dataScope=3（本部门）
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 3 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
    });

    it("非超管不能重置超管密码", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: true,
        status: 1,
      });

      await expect(
        service.resetPassword(BigInt(2), { password: "Attack123" }, scopedUser),
      ).rejects.toThrow("无权操作超级管理员");
    });

    it("非超管不能停用超管", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: true,
        status: 1,
      });

      await expect(
        service.update(BigInt(2), { status: 0 }, scopedUser),
      ).rejects.toThrow("无权操作超级管理员");
    });

    it("非超管不能修改自己的角色", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(42),
        isAdmin: false,
        status: 1,
      });

      await expect(
        service.update(BigInt(42), { roleIds: ["2"] }, scopedUser),
      ).rejects.toThrow("不能修改自己的状态或角色");
    });

    it("非超管不能授予自己角色集合外的角色", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
      });

      await expect(
        service.update(BigInt(2), { roleIds: ["3"] }, scopedUser),
      ).rejects.toThrow("不能授予自己未拥有的角色");
    });

    it("非超管创建用户时不能授予自己未拥有的角色", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);

      await expect(
        service.create(
          {
            username: "newuser",
            nickname: "New",
            password: "pass123",
            roleIds: ["3"],
          },
          scopedUser,
        ),
      ).rejects.toThrow("不能授予自己未拥有的角色");
    });

    it("超管可以重置超管密码", async () => {
      mockPrisma.sysUser.findUnique.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: true,
        status: 1,
      });

      await service.resetPassword(
        BigInt(2),
        { password: "Newpass123" },
        adminUser,
      );

      expect(mockPasswordHasher.hash).toHaveBeenCalledWith("Newpass123");
    });

    it("scope=3 用户不能更新其他部门用户", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);

      await expect(
        service.update(BigInt(99), { nickname: "x" }, scopedUser),
      ).rejects.toThrow("不存在或无权操作");
    });

    it("scope=3 用户不能删除其他部门用户", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);

      await expect(service.remove(BigInt(99), scopedUser)).rejects.toThrow(
        "不存在或无权操作",
      );
    });

    it("非超管批量操作不能包含超管", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: true },
      ]);

      await expect(
        service.batchUpdateStatus({ ids: ["2"], status: 0 }, scopedUser),
      ).rejects.toThrow("无权操作超级管理员");
    });

    it("非超管创建用户时不能指定数据范围外的部门", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);

      await expect(
        service.create(
          {
            username: "newuser",
            nickname: "New",
            password: "pass123",
            deptId: "20",
          },
          scopedUser,
        ),
      ).rejects.toThrow("无权将用户分配到该部门");
    });

    it("非超管创建用户时可指定本部门", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);
      defaultTx.sysUser.create.mockResolvedValue({ userId: BigInt(2) });

      await service.create(
        {
          username: "newuser",
          nickname: "New",
          password: "pass123",
          deptId: "10",
        },
        scopedUser,
      );

      const callArgs = defaultTx.sysUser.create.mock.calls[0]?.[0];
      expect(callArgs.data.deptId).toBe(BigInt(10));
    });

    it("非超管不能修改自己的部门", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(42),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });

      await expect(
        service.update(BigInt(42), { deptId: "11" }, scopedUser),
      ).rejects.toThrow("不能修改自己的部门");
    });

    it("非超管不能把其他用户移到范围外部门", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });

      await expect(
        service.update(BigInt(2), { deptId: "20" }, scopedUser),
      ).rejects.toThrow("无权将用户分配到该部门");
    });

    it("非超管不能重置拥有更高权限角色的用户密码", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint } }) => {
          if (args?.where?.userId === BigInt(2)) {
            return [{ roleId: BigInt(3) }];
          }
          return [{ roleId: BigInt(2) }];
        },
      );

      await expect(
        service.resetPassword(BigInt(2), { password: "Attack123" }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(mockPasswordHasher.hash).not.toHaveBeenCalled();
    });

    it.each([
      ["邮箱", { email: "attacker@example.com" }],
      ["手机号", { phoneNumber: "13900000000" }],
      ["昵称", { nickname: "篡改昵称" }],
    ])("非超管不能修改拥有更高权限角色用户的资料字段：%s", async (_label, data) => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        username: "senior",
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint } }) => {
          if (args?.where?.userId === BigInt(2)) {
            return [{ roleId: BigInt(3) }];
          }
          return [{ roleId: BigInt(2) }];
        },
      );

      await expect(
        service.update(BigInt(2), data, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("非超管可以修改相同角色层级用户的资料字段", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        username: "peer",
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(2) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(
        BigInt(2),
        { email: "peer@example.com", phoneNumber: "13800000000", nickname: "Peer" },
        scopedUser,
      );

      expect(mockTx.sysUser.updateMany).toHaveBeenCalled();
      expect(mockTx.sysUser.updateMany.mock.calls[0]?.[0].data).toMatchObject({
        email: "peer@example.com",
        phoneNumber: "13800000000",
        nickname: "Peer",
      });
    });

    it("非超管更新时事务内写入应复用数据范围谓词", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        username: "peer",
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(2) }),
        },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.update(BigInt(2), { nickname: "Peer" }, scopedUser);

      // 授权检查与写入必须是同一个「主键 + 数据范围」谓词，
      // 否则检查通过后目标被移出范围，写入仍会按主键执行。
      expect(mockTx.sysUser.updateMany).toHaveBeenCalledWith({
        where: {
          userId: BigInt(2),
          deptId: { in: [BigInt(10)] },
        },
        data: expect.objectContaining({ nickname: "Peer" }),
      });
    });

    it("写入后目标角色被并发提升时应整体回滚", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        username: "peer",
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      // 前置检查通过（角色 2），updateMany 锁定用户行后目标在事务内复查时被提升
      const mockTx = {
        sysUser: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          findFirst: vi.fn().mockResolvedValue({ userId: BigInt(2) }),
        },
        sysUserRole: {
          findMany: vi.fn(async (args: { where?: { userId?: bigint } }) =>
            args.where?.userId === BigInt(2)
              ? [{ roleId: BigInt(3) }]
              : [{ roleId: BigInt(2) }],
          ),
          deleteMany: vi.fn(),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.update(BigInt(2), { roleIds: ["2"] }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(mockUserRoleService.assignRoles).not.toHaveBeenCalled();
    });

    it("非超管不能修改拥有更高权限角色用户的角色", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint } }) => {
          if (args?.where?.userId === BigInt(2)) {
            return [{ roleId: BigInt(3) }];
          }
          return [{ roleId: BigInt(2) }];
        },
      );

      await expect(
        service.update(BigInt(2), { roleIds: ["2"] }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(mockUserRoleService.assignRoles).not.toHaveBeenCalled();
    });

    it("非超管不能删除拥有更高权限角色的用户", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint } }) => {
          if (args?.where?.userId === BigInt(2)) {
            return [{ roleId: BigInt(3) }];
          }
          return [{ roleId: BigInt(2) }];
        },
      );

      await expect(service.remove(BigInt(2), scopedUser)).rejects.toThrow(
        "无权操作角色权限高于自己的用户",
      );
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("scope=3 用户删除时事务内复用数据范围谓词，检查后被移出范围应返回 404", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      const mockTx = {
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        sysUserRole: {
          findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
          deleteMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(service.remove(BigInt(2), scopedUser)).rejects.toThrow(
        "用户不存在或无权操作",
      );
      expect(mockTx.sysUser.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: BigInt(2),
            deptId: { in: [BigInt(10)] },
          }),
        }),
      );
      expect(mockUserRoleService.removeByUserIds).not.toHaveBeenCalled();
    });

    it("删除事务内在锁定用户行后复查角色层级，检查后被提升角色应回滚", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      // 前置检查通过（角色 2），updateMany 锁定用户行后目标被提升为角色 3
      const mockTx = {
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        sysUserRole: {
          findMany: vi.fn(async (args: { where?: { userId?: bigint } }) =>
            args.where?.userId === BigInt(2)
              ? [{ roleId: BigInt(3) }]
              : [{ roleId: BigInt(2) }],
          ),
          deleteMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(service.remove(BigInt(2), scopedUser)).rejects.toThrow(
        "无权操作角色权限高于自己的用户",
      );
      expect(mockUserRoleService.removeByUserIds).not.toHaveBeenCalled();
    });

    it("非超管批量删除不能包含更高权限角色的用户", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
      ]);
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint | { in: bigint[] } } }) => {
          if (args?.where?.userId === BigInt(42)) {
            return [{ roleId: BigInt(2) }];
          }
          return [{ userId: BigInt(2), roleId: BigInt(3) }];
        },
      );

      await expect(
        service.batchRemove({ ids: ["2"] }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("非超管批量启用/停用不能包含更高权限角色的用户", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
      ]);
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint | { in: bigint[] } } }) => {
          if (args?.where?.userId === BigInt(42)) {
            return [{ roleId: BigInt(2) }];
          }
          return [{ userId: BigInt(2), roleId: BigInt(3) }];
        },
      );

      await expect(
        service.batchUpdateStatus({ ids: ["2"], status: 0 }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(mockPrisma.sysUser.updateMany).not.toHaveBeenCalled();
    });

    it("非超管批量删除事务内复查角色层级，前置检查后被提升角色应拒绝写入", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
      ]);
      // 前置检查时目标与操作者同角色，事务内复查时已被追加更高角色
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);
      const txRoleQuery = vi
        .fn()
        .mockResolvedValueOnce([{ roleId: BigInt(2) }])
        .mockResolvedValueOnce([{ userId: BigInt(2), roleId: BigInt(3) }]);
      const mockTx = {
        sysUserRole: {
          findMany: txRoleQuery,
          deleteMany: vi.fn().mockResolvedValue({}),
        },
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.batchRemove({ ids: ["2"] }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(txRoleQuery).toHaveBeenCalledTimes(2);
      expect(mockTx.sysUser.updateMany).not.toHaveBeenCalled();
      expect(mockUserRoleService.removeByUserIds).not.toHaveBeenCalled();
      expect(mockCacheHelper.invalidateFor).not.toHaveBeenCalled();
    });

    it("非超管批量改状态事务内复查角色层级，前置检查后被提升角色应拒绝写入", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([
        { userId: BigInt(2), isAdmin: false },
      ]);
      // 前置检查时目标与操作者同角色，事务内复查时已被追加更高角色
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);
      const txRoleQuery = vi
        .fn()
        .mockResolvedValueOnce([{ roleId: BigInt(2) }])
        .mockResolvedValueOnce([{ userId: BigInt(2), roleId: BigInt(3) }]);
      const mockTx = {
        sysUser: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
        sysUserRole: { findMany: txRoleQuery },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await expect(
        service.batchUpdateStatus({ ids: ["2"], status: 0 }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      expect(txRoleQuery).toHaveBeenCalledTimes(2);
      expect(mockTx.sysUser.updateMany).not.toHaveBeenCalled();
      expect(mockCacheHelper.invalidateFor).not.toHaveBeenCalled();
    });

    it("非超管可重置拥有相同角色用户的密码", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(
        async (args: { where?: { userId?: bigint } }) => {
          // 操作者与目标用户都拥有角色 2
          return [{ roleId: BigInt(2) }];
        },
      );

      await service.resetPassword(
        BigInt(2),
        { password: "Newpass123" },
        scopedUser,
      );

      expect(mockPasswordHasher.hash).toHaveBeenCalledWith("Newpass123");
    });

    it("非超管重置密码时事务内写入应复用数据范围谓词", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);

      await service.resetPassword(
        BigInt(2),
        { password: "Newpass123" },
        scopedUser,
      );

      expect(defaultTx.sysUser.updateMany).toHaveBeenCalledWith({
        where: {
          userId: BigInt(2),
          deptId: { in: [BigInt(10)] },
        },
        data: expect.objectContaining({
          mustChangePassword: true,
          authVersion: { increment: 1 },
        }),
      });
    });

    it("重置密码后目标角色被并发提升时应整体回滚", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        userId: BigInt(2),
        isAdmin: false,
        status: 1,
        deptId: BigInt(10),
      });
      // 前置检查通过（根客户端角色 2），事务内复查时目标被提升为角色 3
      defaultTx.sysUserRole.findMany
        .mockResolvedValueOnce([{ roleId: BigInt(2) }])
        .mockResolvedValueOnce([{ roleId: BigInt(3) }]);

      await expect(
        service.resetPassword(BigInt(2), { password: "Newpass123" }, scopedUser),
      ).rejects.toThrow("无权操作角色权限高于自己的用户");
      // 事务内复查失败：缓存不能按「成功」清理
      expect(mockCacheHelper.invalidateFor).not.toHaveBeenCalled();
    });
  });

  describe("边界参数处理", () => {
    it("应处理空字符串搜索", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      const result = await service.list({
        pageNum: 1,
        pageSize: 10,
        username: "",
        status: undefined,
      }, adminUser);

      expect(mockPrisma.sysUser.findMany).toHaveBeenCalled();
      expect(result).toBeDefined();
    });

    it("超大分页参数应被拒绝", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await expect(
        service.list({ pageNum: 1, pageSize: 10000 }, adminUser),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("负数分页参数应被拒绝", async () => {
      mockPrisma.sysUser.findMany.mockResolvedValue([]);
      mockPrisma.sysUser.count.mockResolvedValue(0);

      await expect(
        service.list({ pageNum: -1, pageSize: -10 }, adminUser),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe("revealSensitiveFields", () => {
    const requestInfo = {
      method: "GET",
      url: "/sys-users/1/sensitive",
      ip: "127.0.0.1",
    };

    it("应在数据范围内返回字段并写审计", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        email: "a@b.com",
        phoneNumber: "13800138000",
        loginIp: "10.0.0.1",
      });

      const result = await service.revealSensitiveFields(
        1n,
        "email",
        adminUser,
        requestInfo,
      );

      expect(result).toEqual({ fields: { email: "a@b.com" } });
      expect(mockSensitiveAudit.record).toHaveBeenCalledWith(
        { scene: "user-list", targetId: "1", fields: ["email"] },
        adminUser,
        requestInfo,
      );
    });

    it("范围外或不存在时返回 404 且不写审计", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue(null);

      await expect(
        service.revealSensitiveFields(1n, undefined, adminUser, requestInfo),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(mockSensitiveAudit.record).not.toHaveBeenCalled();
    });

    it("拒绝白名单外字段", async () => {
      mockPrisma.sysUser.findFirst.mockResolvedValue({
        email: null,
        phoneNumber: null,
        loginIp: null,
      });

      await expect(
        service.revealSensitiveFields(1n, "password", adminUser, requestInfo),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mockSensitiveAudit.record).not.toHaveBeenCalled();
    });
  });
});

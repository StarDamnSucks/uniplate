/**
 * @file 角色管理服务单元测试
 *
 * 测试 SysRoleService 的业务逻辑：
 * - 查询未删除的角色列表
 * - 创建角色（默认值处理）
 * - 逻辑删除角色
 */

import type { CurrentUser } from "@uniplate/server-core";
import { RoleAuthzService } from "../role-authz.service";
import { RoleGrantService } from "../role-grant.service";
import { SysRoleService } from "../sys-role.service";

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

/** 非超管操作者（拥有 system:role:edit） */
const normalUser: CurrentUser = {
  ...adminUser,
  id: "2",
  username: "operator",
  isAdmin: false,
  roleIds: ["2"],
};

// 模拟 PrismaService
const mockPrisma = {
  sysRole: {
    findMany: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findUnique: vi.fn(),
    findFirst: vi.fn(),
  },
  sysRoleMenu: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
    createMany: vi.fn(),
  },
  sysUserRole: {
    count: vi.fn(),
    findMany: vi.fn(),
  },
  sysRoleDept: {
    findMany: vi.fn(),
    deleteMany: vi.fn(),
    createMany: vi.fn(),
  },
  sysDept: {
    count: vi.fn(),
    findMany: vi.fn(),
  },
  sysMenu: {
    count: vi.fn(),
  },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
};

const mockCacheHelper = {
  invalidateFor: vi.fn(),
  clearUserPermissionCache: vi.fn(),
  clearUserPermissionCaches: vi.fn(),
  clearAllPermissionCache: vi.fn(),
  getOrSetVersioned: vi.fn(),
};

/**
 * 按 SQL 文本区分事务内的行锁查询
 *
 * assignMenus / assignDepts 会先锁角色行、再锁菜单/部门行；
 * 单一 mockResolvedValue 无法区分两次查询，会让断言错位。
 */
function mockLockQuery(rows: {
  role?: unknown[];
  menu?: unknown[];
  dept?: unknown[];
}) {
  return vi.fn(async (sql: any) => {
    const text = sql.strings.join(" ");
    if (text.includes("FROM sys_role"))
      return rows.role ?? [{ role_id: BigInt(1) }];
    if (text.includes("FROM sys_menu")) return rows.menu ?? [];
    if (text.includes("FROM sys_dept")) return rows.dept ?? [];
    return [];
  });
}

describe("SysRoleService", () => {
  let service: SysRoleService;

  beforeEach(() => {
    const roleAuthz = new RoleAuthzService(
      mockPrisma as any,
      mockCacheHelper as any,
    );
    const roleGrant = new RoleGrantService(
      mockPrisma as any,
      mockCacheHelper as any,
      roleAuthz,
    );
    service = new SysRoleService(
      mockPrisma as any,
      mockCacheHelper as any,
      roleGrant,
      roleAuthz,
    );
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation(async (fn: any) =>
      fn(mockPrisma),
    );
    mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
  });

  describe("角色部门数据权限", () => {
    it("创建角色时可在同一事务内写入部门", async () => {
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(2), status: 1 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      mockPrisma.sysRole.create.mockResolvedValue({ roleId: BigInt(1) });
      mockPrisma.$queryRaw.mockResolvedValue([{ dept_id: BigInt(2) }]);

      await service.create(
        {
          roleName: "自定义角色",
          roleKey: "custom_role",
          dataScope: 2,
          deptIds: ["2", "2"],
        },
        adminUser,
      );

      expect(mockPrisma.sysRoleDept.deleteMany).toHaveBeenCalledWith({
        where: { roleId: BigInt(1) },
      });
      expect(mockPrisma.sysRoleDept.createMany).toHaveBeenCalledWith({
        data: [{ roleId: BigInt(1), deptId: BigInt(2) }],
      });
    });

    it("非自定义数据权限不允许携带部门", async () => {
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);

      await expect(
        service.create(
          {
            roleName: "全部数据角色",
            roleKey: "all_role",
            dataScope: 1,
            deptIds: ["2"],
          },
          adminUser,
        ),
      ).rejects.toThrow("仅自定义数据权限可分配部门");
      expect(mockPrisma.sysRole.create).not.toHaveBeenCalled();
    });

    it("非超管创建自定义角色时不能分配超出自身数据权限范围的部门", async () => {
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);
      // 拥有 system:role:grant
      mockPrisma.$queryRaw.mockImplementation(async (strings: unknown) =>
        (strings as string[]).join(" ").includes("DISTINCT m.permission")
          ? [{ permission: "system:role:grant" }]
          : [],
      );
      mockCacheHelper.getOrSetVersioned.mockImplementation(
        async (
          key: string,
          _versionKey: string,
          factory: () => Promise<unknown>,
        ) => {
          if (key.startsWith("cache:datascope:")) {
            return { dataScope: 3, deptIds: [] };
          }
          return factory();
        },
      );

      await expect(
        service.create(
          {
            roleName: "越界角色",
            roleKey: "out_of_scope",
            dataScope: 2,
            deptIds: ["99"],
          },
          normalUser,
        ),
      ).rejects.toThrow("数据权限范围");
      expect(mockPrisma.sysRole.create).not.toHaveBeenCalled();
    });

    it("非超管创建自定义角色时可分配自身数据权限范围内的部门", async () => {
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);
      mockPrisma.$queryRaw.mockImplementation(
        async (first: any) => {
          const text = Array.isArray(first)
            ? first.join(" ")
            : first.strings.join(" ");
          return text.includes("DISTINCT m.permission")
            ? [{ permission: "system:role:grant" }]
            : [{ dept_id: BigInt(1) }];
        },
      );
      mockCacheHelper.getOrSetVersioned.mockImplementation(
        async (
          key: string,
          _versionKey: string,
          factory: () => Promise<unknown>,
        ) => {
          if (key.startsWith("cache:datascope:")) {
            return { dataScope: 3, deptIds: [] };
          }
          return factory();
        },
      );
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(1), status: 1 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      mockPrisma.sysRole.create.mockResolvedValue({ roleId: BigInt(5) });

      await service.create(
        {
          roleName: "范围内角色",
          roleKey: "in_scope",
          dataScope: 2,
          deptIds: ["1"],
        },
        normalUser,
      );

      expect(mockPrisma.sysRoleDept.createMany).toHaveBeenCalledWith({
        data: [{ roleId: BigInt(5), deptId: BigInt(1) }],
      });
    });

    it("getRoleDepts 应返回字符串 ID", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([
        { deptId: BigInt(2) },
        { deptId: BigInt(3) },
      ]);

      const result = await service.getRoleDepts(BigInt(1), adminUser);

      expect(result).toEqual(["2", "3"]);
    });

    it("非超管不能读取系统内置角色的部门授权", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        isSystem: true,
      });

      await expect(
        service.getRoleDepts(BigInt(1), normalUser),
      ).rejects.toThrow("无权查看系统内置角色授权");
      expect(mockPrisma.sysRoleDept.findMany).not.toHaveBeenCalled();
    });

    it("非超管不能读取超出自身数据范围的部门授权", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(4),
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(async (args: any) => {
        const where = args?.where ?? {};
        if (where.userId === BigInt(2)) return [{ roleId: BigInt(2) }];
        if (where.roleId === BigInt(4)) return []; // 目标角色没有成员
        return [];
      });
      mockPrisma.sysRole.findMany.mockResolvedValue([]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([
        { deptId: BigInt(2) },
      ]);
      mockCacheHelper.getOrSetVersioned.mockImplementation(
        async (_key: string, _version: string, factory: () => unknown) =>
          factory(),
      );

      await expect(
        service.getRoleDepts(BigInt(4), normalUser),
      ).rejects.toThrow("无权查看超出自身数据权限范围的部门授权");
    });

    it("assignDepts 应去重、校验并替换关联", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        dataScope: 2,
      });
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(2), status: 1 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      const tx = {
        $queryRaw: mockLockQuery({ dept: [{ dept_id: BigInt(2) }] }),
        sysRoleDept: {
          deleteMany: vi.fn(),
          createMany: vi.fn(),
          findMany: mockPrisma.sysRoleDept.findMany,
        },
        sysDept: { findMany: mockPrisma.sysDept.findMany },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);

      await service.assignDepts(BigInt(1), ["2", "2"], adminUser);

      expect(mockPrisma.sysDept.findMany).toHaveBeenCalledWith({
        where: { deptId: { in: [BigInt(2)] } },
        select: { deptId: true, status: true },
      });
      expect(tx.sysRoleDept.createMany).toHaveBeenCalledWith({
        data: [{ roleId: BigInt(1), deptId: BigInt(2) }],
      });
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "role",
        id: BigInt(1),
        fields: ["depts"],
      });
    });

    it("assignDepts 应先锁定角色行与部门行再写关联表（统一加锁顺序）", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        dataScope: 2,
      });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
      const order: string[] = [];
      const tx = {
        $queryRaw: vi.fn(async (sql: any) => {
          if (sql.strings.join(" ").includes("FROM sys_role")) {
            order.push("role-lock");
            return [{ role_id: BigInt(1) }];
          }
          order.push("dept-lock");
          return [{ dept_id: BigInt(2) }];
        }),
        sysRoleDept: {
          deleteMany: vi.fn(async () => {
            order.push("write");
          }),
          createMany: vi.fn(),
          findMany: mockPrisma.sysRoleDept.findMany,
        },
        sysDept: { findMany: mockPrisma.sysDept.findMany },
      };
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(2), status: 1 },
      ]);
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.assignDepts(BigInt(1), ["2"], adminUser);

      expect(order).toEqual(["role-lock", "dept-lock", "write"]);
    });

    it("部门不存在时应拒绝分配", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        dataScope: 2,
      });
      mockPrisma.sysDept.findMany.mockResolvedValue([]);
      mockPrisma.$queryRaw.mockImplementation(
        mockLockQuery({ role: [{ role_id: BigInt(1) }], dept: [] }),
      );

      await expect(
        service.assignDepts(BigInt(1), ["999"], adminUser),
      ).rejects.toThrow("部分部门不存在或已停用");
    });

    it("角色已被并发删除时 assignDepts 应返回 404 而不是 500", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        dataScope: 2,
      });
      const tx = {
        // 删除事务先提交：角色行锁查询在等待后查不到未删除角色
        $queryRaw: mockLockQuery({ role: [] }),
        sysRoleDept: { deleteMany: vi.fn(), createMany: vi.fn() },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await expect(
        service.assignDepts(BigInt(1), [], adminUser),
      ).rejects.toThrow(/角色.*不存在/);
      expect(tx.sysRoleDept.deleteMany).not.toHaveBeenCalled();
    });

    it("非自定义数据权限角色不允许分配非空部门", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        dataScope: 3,
      });

      await expect(
        service.assignDepts(BigInt(1), ["2"], adminUser),
      ).rejects.toThrow("仅自定义数据权限可分配部门");
    });

    it("非自定义数据权限角色允许清空部门", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        dataScope: 3,
      });
      const tx = {
        $queryRaw: mockLockQuery({}),
        sysRoleDept: { deleteMany: vi.fn() },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.assignDepts(BigInt(1), [], adminUser);

      expect(tx.sysRoleDept.deleteMany).toHaveBeenCalledWith({
        where: { roleId: BigInt(1) },
      });
    });
  });

  describe("list", () => {
    it("超管 listOptions 应返回全部启用角色选项", async () => {
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(1), roleName: "管理员", roleKey: "admin" },
      ]);

      const result = await service.listOptions(adminUser);

      expect(result).toHaveLength(1);
      expect(mockPrisma.sysUserRole.findMany).not.toHaveBeenCalled();
      expect(mockPrisma.sysRole.findMany).toHaveBeenCalledWith({
        where: { status: 1 },
        select: { roleId: true, roleName: true, roleKey: true },
        orderBy: [{ roleSort: "asc" }, { roleId: "asc" }],
      });
    });

    it("非超管 listOptions 仅返回数据库实时关联的启用角色", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(7) },
      ]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(7), roleName: "普通角色", roleKey: "normal" },
      ]);

      const result = await service.listOptions({
        ...normalUser,
        // JWT 中的旧角色不应参与可授予范围判定
        roleIds: ["999"],
      });

      expect(mockPrisma.sysUserRole.findMany).toHaveBeenCalledWith({
        where: {
          userId: BigInt(2),
          role: { status: 1, deletedAt: null },
        },
        select: { roleId: true },
      });
      expect(mockPrisma.sysRole.findMany).toHaveBeenCalledWith({
        where: { status: 1, roleId: { in: [BigInt(7)] } },
        select: { roleId: true, roleName: true, roleKey: true },
        orderBy: [{ roleSort: "asc" }, { roleId: "asc" }],
      });
      expect(result).toEqual([
        { roleId: BigInt(7), roleName: "普通角色", roleKey: "normal" },
      ]);
    });

    it("非超管没有任何启用角色时 listOptions 返回空数组", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);

      const result = await service.listOptions(normalUser);

      expect(result).toEqual([]);
      expect(mockPrisma.sysRole.findMany).not.toHaveBeenCalled();
    });

    it("应使用 roleId 作为稳定排序", async () => {
      mockPrisma.sysRole.findMany.mockResolvedValue([]);
      mockPrisma.sysRole.count.mockResolvedValue(0);

      await service.list({});

      const callArgs = mockPrisma.sysRole.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { roleSort: "asc" },
        { roleId: "asc" },
      ]);
    });

    it("应按白名单字段排序并追加稳定排序键", async () => {
      mockPrisma.sysRole.findMany.mockResolvedValue([]);
      mockPrisma.sysRole.count.mockResolvedValue(0);

      await service.list({ sortField: "roleName", sortOrder: "desc" });

      const callArgs = mockPrisma.sysRole.findMany.mock.calls[0]?.[0];
      expect(callArgs.orderBy).toEqual([
        { roleName: "desc" },
        { roleId: "desc" },
      ]);
    });

    it("白名单外排序字段应返回 400", async () => {
      await expect(
        service.list({ sortField: "roleKeySearch" }),
      ).rejects.toThrow("不支持的排序字段：roleKeySearch");
    });

    it("list 查询必须排除生成列 roleKeySearch", async () => {
      mockPrisma.sysRole.findMany.mockResolvedValue([]);
      mockPrisma.sysRole.count.mockResolvedValue(0);

      await service.list({ pageNum: 1, pageSize: 10 });

      const callArgs = mockPrisma.sysRole.findMany.mock.calls[0]?.[0];
      expect(callArgs.select).toBeDefined();
      expect(callArgs.select.roleKeySearch).toBeUndefined();
      expect(callArgs.select.roleId).toBe(true);
      expect(callArgs.select.roleKey).toBe(true);
    });

    it("应返回角色列表（支持分页）", async () => {
      mockPrisma.sysRole.findMany.mockResolvedValue([{ roleId: 1 }]);
      mockPrisma.sysRole.count.mockResolvedValue(1);
      const result = await service.list({});
      expect(result.rows).toHaveLength(1);
      expect(result.total).toBe(1);
    });
  });

  describe("create", () => {
    it("应使用提供的数据创建角色", async () => {
      mockPrisma.sysRole.create.mockResolvedValue({ roleId: 1 });
      await service.create(
        {
          roleName: "Admin",
          roleKey: "admin",
          roleSort: 1,
          status: 1,
        },
        adminUser,
      );
      expect(mockPrisma.sysRole.create).toHaveBeenCalled();
      const callArgs = mockPrisma.sysRole.create.mock.calls[0]?.[0];
      expect(callArgs.data.isSystem).toBeUndefined();
      expect(callArgs.select.roleKeySearch).toBeUndefined();
      expect(callArgs.select.roleId).toBe(true);
    });

    it("创建停用角色时应保留 status=0", async () => {
      mockPrisma.sysRole.create.mockResolvedValue({ roleId: 2 });
      await service.create(
        {
          roleName: "Disabled",
          roleKey: "disabled",
          status: 0,
        },
        adminUser,
      );
      const callArgs = mockPrisma.sysRole.create.mock.calls[0]?.[0];
      expect(callArgs.data.status).toBe(0);
    });

    it("应持久化 remark 备注字段", async () => {
      mockPrisma.sysRole.create.mockResolvedValue({ roleId: 3 });
      await service.create(
        {
          roleName: "HasRemark",
          roleKey: "has_remark",
          remark: "测试备注",
        },
        adminUser,
      );
      const callArgs = mockPrisma.sysRole.create.mock.calls[0]?.[0];
      expect(callArgs.data.remark).toBe("测试备注");
    });

    it("可选字段应使用默认值", async () => {
      mockPrisma.sysRole.create.mockResolvedValue({ roleId: 1 });
      await service.create({ roleName: "Test", roleKey: "test" }, adminUser);
      const callArgs = mockPrisma.sysRole.create.mock.calls[0]?.[0];
      expect(callArgs.data.roleSort).toBe(0);
      expect(callArgs.data.dataScope).toBe(5);
      expect(callArgs.data.status).toBe(1);
    });

    it("非超管无 role:grant 不能创建全部数据权限角色", async () => {
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.create(
          { roleName: "全部数据", roleKey: "all_data", dataScope: 1 },
          normalUser,
        ),
      ).rejects.toThrow("system:role:grant");
      expect(mockPrisma.sysRole.create).not.toHaveBeenCalled();
    });

    it("非超管无 role:grant 不能创建空部门的自定义数据权限角色", async () => {
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.create(
          { roleName: "自定义", roleKey: "custom_empty", dataScope: 2 },
          normalUser,
        ),
      ).rejects.toThrow("system:role:grant");
      expect(mockPrisma.sysRole.create).not.toHaveBeenCalled();
    });

    it.each([3, 4])(
      "非超管无 role:grant 不能创建 dataScope=%i 的角色",
      async (dataScope) => {
        mockPrisma.sysRole.findFirst.mockResolvedValue(null);
        mockPrisma.$queryRaw.mockResolvedValue([]);

        await expect(
          service.create(
            {
              roleName: `范围${dataScope}`,
              roleKey: `scope_${dataScope}`,
              dataScope,
            },
            normalUser,
          ),
        ).rejects.toThrow("system:role:grant");
        expect(mockPrisma.sysRole.create).not.toHaveBeenCalled();
      },
    );
  });

  describe("remove", () => {
    it("应逻辑删除角色", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysUserRole.count.mockResolvedValue(0);
      const mockTx = {
        $queryRaw: vi.fn().mockResolvedValue([{ role_id: BigInt(1) }]),
        sysUserRole: { count: vi.fn().mockResolvedValue(0) },
        sysRoleMenu: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysRoleDept: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysRole: { update: vi.fn().mockResolvedValue({}) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));
      await service.remove(BigInt(1), adminUser);
      expect(mockTx.sysRoleMenu.deleteMany).toHaveBeenCalled();
      expect(mockTx.sysRole.update).toHaveBeenCalledWith({
        where: { roleId: BigInt(1) },
        data: { deletedAt: expect.any(Date) },
      });
    });

    it("应先锁定角色行再统计成员（避免统计后被并发授权）", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      const order: string[] = [];
      const mockTx = {
        $queryRaw: vi.fn(async () => {
          order.push("lock");
          return [{ role_id: BigInt(1) }];
        }),
        sysUserRole: {
          count: vi.fn(async () => {
            order.push("count");
            return 0;
          }),
        },
        sysRoleMenu: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysRoleDept: { deleteMany: vi.fn().mockResolvedValue({}) },
        sysRole: { update: vi.fn().mockResolvedValue({}) },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));

      await service.remove(BigInt(1), adminUser);

      expect(order).toEqual(["lock", "count"]);
    });

    it("有用户关联时应拒绝删除", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysUserRole.count.mockResolvedValue(5);
      mockPrisma.$queryRaw.mockResolvedValue([{ role_id: BigInt(1) }]);
      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "有 5 个用户关联此角色",
      );
    });

    it("系统内置角色应拒绝删除", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "admin",
        isSystem: true,
      });
      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "系统内置角色不允许删除",
      );
    });

    it("角色不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue(null);
      await expect(service.remove(BigInt(999), adminUser)).rejects.toThrow(
        /角色.*不存在/,
      );
    });
  });

  describe("update", () => {
    it("应更新角色字段", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({
        roleId: BigInt(1),
        roleName: "新名称",
      });
      const result = await service.update(
        BigInt(1),
        { roleName: "新名称" },
        adminUser,
      );
      expect(mockPrisma.sysRole.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { roleId: BigInt(1) },
          data: { roleName: "新名称" },
        }),
      );
      expect(result.roleName).toBe("新名称");
    });

    it("应只更新提供的字段", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(1) });
      await service.update(BigInt(1), { roleSort: 5 }, adminUser);
      const callArgs = mockPrisma.sysRole.update.mock.calls[0]?.[0];
      expect(callArgs.data).toEqual({ roleSort: 5 });
      expect(callArgs.data.roleName).toBeUndefined();
      expect(callArgs.select.roleKeySearch).toBeUndefined();
      expect(callArgs.select.roleId).toBe(true);
    });

    it("dataScope 变更时应清除关联用户缓存", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(1) });
      await service.update(BigInt(1), { dataScope: 3 }, adminUser);
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "role",
        id: BigInt(1),
        fields: ["dataScope"],
      });
    });

    it("dataScope 移出自定义范围时应清理旧部门关联", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(1) });

      await service.update(BigInt(1), { dataScope: 3 }, adminUser);

      expect(mockPrisma.sysRoleDept.deleteMany).toHaveBeenCalledWith({
        where: { roleId: BigInt(1) },
      });
    });

    it("status 变更时应清除关联用户缓存", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        roleKey: "test",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(2) });
      await service.update(BigInt(2), { status: 0 }, adminUser);
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "role",
        id: BigInt(2),
        fields: ["status"],
      });
    });

    it("仅修改 roleKey 大小写时不应误报重复", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "Admin",
        isSystem: false,
      });
      mockPrisma.sysRole.findFirst.mockResolvedValue(null);
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(1) });

      await service.update(BigInt(1), { roleKey: "admin" }, adminUser);

      expect(mockPrisma.sysRole.findFirst).toHaveBeenCalledWith({
        where: { roleKey: "admin", roleId: { not: BigInt(1) } },
        select: { roleId: true },
      });
      expect(mockPrisma.sysRole.update).toHaveBeenCalled();
    });

    it("roleKey 重复时应抛出 ConflictException", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        roleKey: "test",
        isSystem: false,
      });
      const p2002Error = Object.assign(new Error("Unique constraint"), {
        code: "P2002",
      });
      mockPrisma.sysRole.update.mockRejectedValue(p2002Error);
      await expect(
        service.update(BigInt(2), { roleKey: "admin" }, adminUser),
      ).rejects.toThrow("角色标识已存在");
    });

    it("系统内置角色不允许修改权限标识或停用", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "admin",
        isSystem: true,
      });
      await expect(
        service.update(BigInt(1), { roleKey: "admin2" }, adminUser),
      ).rejects.toThrow("系统内置角色不允许修改权限标识");
      await expect(
        service.update(BigInt(1), { status: 0 }, adminUser),
      ).rejects.toThrow("系统内置角色不允许停用");
    });

    it("非内置角色即使 roleKey 为 admin 也按普通角色处理", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        roleKey: "admin",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(2) });

      await service.update(BigInt(2), { status: 0 }, adminUser);

      expect(mockPrisma.sysRole.update).toHaveBeenCalled();
    });

    it("非超管不能修改自己所属角色", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        roleKey: "operator",
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);

      await expect(
        service.update(BigInt(2), { roleName: "提权" }, normalUser),
      ).rejects.toThrow("不能修改自己所属角色");
      expect(mockPrisma.sysRole.update).not.toHaveBeenCalled();
    });

    it("非超管无 role:grant 不能修改数据权限范围", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        roleKey: "operator",
        dataScope: 5,
        isSystem: false,
      });
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.update(BigInt(2), { dataScope: 3 }, normalUser),
      ).rejects.toThrow("system:role:grant");
      expect(mockPrisma.sysRole.update).not.toHaveBeenCalled();
    });

    it("非超管拥有 role:grant 时可以修改数据权限范围", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        roleKey: "operator",
        dataScope: 5,
        isSystem: false,
      });
      mockPrisma.$queryRaw.mockImplementation(async (strings: unknown) =>
        (strings as string[]).join(" ").includes("DISTINCT m.permission")
          ? [{ permission: "system:role:grant" }]
          : [],
      );
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(2) });

      await service.update(BigInt(2), { dataScope: 3 }, normalUser);

      expect(mockPrisma.sysRole.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { roleId: BigInt(2) },
          data: { dataScope: 3 },
        }),
      );
    });

    it("非超管不能修改系统内置角色", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(3),
        roleKey: "system",
        dataScope: 1,
        isSystem: true,
      });

      await expect(
        service.update(BigInt(3), { roleName: "改名" }, normalUser),
      ).rejects.toThrow("无权修改系统内置角色");
    });

    it("超管可以修改自己所属角色", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleKey: "admin",
        isSystem: false,
      });
      mockPrisma.sysRole.update.mockResolvedValue({ roleId: BigInt(1) });

      await service.update(BigInt(1), { roleName: "超管" }, adminUser);

      expect(mockPrisma.sysRole.update).toHaveBeenCalled();
    });

    it("内置角色不允许修改名称与数据权限范围", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        roleName: "管理员",
        roleKey: "admin",
        dataScope: 1,
        isSystem: true,
      });

      await expect(
        service.update(BigInt(1), { roleName: "新名称" }, adminUser),
      ).rejects.toThrow("系统内置角色不允许修改名称");
      await expect(
        service.update(BigInt(1), { dataScope: 5 }, adminUser),
      ).rejects.toThrow("系统内置角色不允许修改数据权限范围");
    });
  });

  describe("getRoleMenus", () => {
    it("应返回角色关联的菜单ID列表", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      mockPrisma.sysRoleMenu.findMany.mockResolvedValue([
        { menuId: BigInt(10) },
        { menuId: BigInt(20) },
      ]);
      const result = await service.getRoleMenus(BigInt(1), adminUser);
      expect(result).toEqual(["10", "20"]);
    });

    it("角色不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue(null);
      await expect(service.getRoleMenus(BigInt(999), adminUser)).rejects.toThrow(
        /角色.*不存在/,
      );
    });

    it("无菜单关联时应返回空数组", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      mockPrisma.sysRoleMenu.findMany.mockResolvedValue([]);
      const result = await service.getRoleMenus(BigInt(1), adminUser);
      expect(result).toEqual([]);
    });

    it("非超管不能读取系统内置角色的菜单授权", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(1),
        isSystem: true,
      });

      await expect(
        service.getRoleMenus(BigInt(1), normalUser),
      ).rejects.toThrow("无权查看系统内置角色授权");
      expect(mockPrisma.sysRoleMenu.findMany).not.toHaveBeenCalled();
    });

    it("非超管不能读取成员拥有更高权限的角色菜单授权", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(4),
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(async (args: any) => {
        const where = args?.where ?? {};
        if (where.userId === BigInt(2)) return [{ roleId: BigInt(2) }];
        if (where.roleId === BigInt(4)) return [{ userId: BigInt(9) }];
        if (where.userId?.in)
          return [{ roleId: BigInt(2) }, { roleId: BigInt(5) }];
        return [];
      });

      await expect(
        service.getRoleMenus(BigInt(4), normalUser),
      ).rejects.toThrow("无权操作拥有更高权限成员的角色");
      expect(mockPrisma.sysRoleMenu.findMany).not.toHaveBeenCalled();
    });
  });

  describe("assignMenus", () => {
    it("应全量替换角色菜单，并在事务内依次锁定角色与菜单", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      const order: string[] = [];
      const queryRaw = mockLockQuery({
        menu: [{ menu_id: BigInt(10) }, { menu_id: BigInt(20) }],
      });
      const txQueryRaw = vi.fn(async (sql: any) => {
        order.push(
          sql.strings.join(" ").includes("FROM sys_role")
            ? "role-lock"
            : "menu-lock",
        );
        return queryRaw(sql);
      });
      const mockTx = {
        $queryRaw: txQueryRaw,
        sysRoleMenu: {
          deleteMany: vi.fn(async () => {
            order.push("write");
            return {};
          }),
          createMany: vi.fn().mockResolvedValue({}),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);

      const result = await service.assignMenus(
        BigInt(1),
        ["10", "20"],
        adminUser,
      );
      expect(result).toEqual({ success: true });
      expect(mockTx.sysRoleMenu.deleteMany).toHaveBeenCalledWith({
        where: { roleId: BigInt(1) },
      });
      expect(mockTx.sysRoleMenu.createMany).toHaveBeenCalledWith({
        data: [
          { roleId: BigInt(1), menuId: BigInt(10) },
          { roleId: BigInt(1), menuId: BigInt(20) },
        ],
      });
      expect(order).toEqual(["role-lock", "menu-lock", "write"]);
      const sql = txQueryRaw.mock.calls[1]?.[0] as {
        strings: string[];
      };
      expect(sql.strings.join(" ")).toContain("FOR SHARE");
      expect(sql.strings.join(" ")).toContain("deleted_at IS NULL");
      expect(mockCacheHelper.invalidateFor).toHaveBeenCalledWith({
        entity: "role",
        id: BigInt(1),
        fields: ["menus"],
      });
    });

    it("空 menuIds 时应只删除旧关联", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      const mockTx = {
        $queryRaw: mockLockQuery({}),
        sysRoleMenu: {
          deleteMany: vi.fn().mockResolvedValue({}),
          createMany: vi.fn(),
        },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);

      await service.assignMenus(BigInt(1), [], adminUser);
      expect(mockTx.sysRoleMenu.deleteMany).toHaveBeenCalled();
      expect(mockTx.sysRoleMenu.createMany).not.toHaveBeenCalled();
    });

    it("角色已被并发删除时 assignMenus 应返回 404 而不是 500", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      const mockTx = {
        // 删除事务先提交：角色行锁查询在等待后查不到未删除角色
        $queryRaw: mockLockQuery({ role: [] }),
        sysRoleMenu: { deleteMany: vi.fn(), createMany: vi.fn() },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(mockTx));
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);

      await expect(
        service.assignMenus(BigInt(1), ["10"], adminUser),
      ).rejects.toThrow(/角色.*不存在/);
      expect(mockTx.sysRoleMenu.deleteMany).not.toHaveBeenCalled();
      expect(mockTx.sysRoleMenu.createMany).not.toHaveBeenCalled();
    });

    it("部分菜单不存在时应抛出 BadRequestException", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(1) });
      // 传了 2 个但只找到 1 个（事务内校验）
      mockPrisma.$queryRaw.mockResolvedValue([{ menu_id: BigInt(10) }]);
      await expect(
        service.assignMenus(BigInt(1), ["10", "999"], adminUser),
      ).rejects.toThrow("部分菜单不存在");
    });

    it("角色不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue(null);
      await expect(
        service.assignMenus(BigInt(999), ["1"], adminUser),
      ).rejects.toThrow(/角色.*不存在/);
    });

    it("非超管不能给自己所属角色分配菜单", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(2) });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);

      await expect(
        service.assignMenus(BigInt(2), ["10"], normalUser),
      ).rejects.toThrow("不能修改自己所属角色");
      expect(mockPrisma.sysRoleMenu.createMany).not.toHaveBeenCalled();
    });

    it("非超管不能修改系统内置角色的菜单", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(3),
        isSystem: true,
      });
      mockPrisma.$queryRaw.mockResolvedValue([{ menu_id: BigInt(10) }]);

      await expect(
        service.assignMenus(BigInt(3), ["10"], normalUser),
      ).rejects.toThrow("无权修改系统内置角色");
      expect(mockPrisma.sysRoleMenu.createMany).not.toHaveBeenCalled();
    });

    it("非超管不能修改成员拥有更高权限的角色菜单", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(4),
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(async (args: any) => {
        const where = args?.where ?? {};
        // assertNotOwnRole：操作者未持有目标角色
        if (where.userId === BigInt(2) && where.roleId === BigInt(4)) return [];
        // 操作者自身角色
        if (where.userId === BigInt(2)) return [{ roleId: BigInt(2) }];
        // 目标角色成员
        if (where.roleId === BigInt(4)) return [{ userId: BigInt(9) }];
        // 成员拥有的角色（含操作者未持有的高权角色 5）
        if (where.userId?.in)
          return [{ roleId: BigInt(2) }, { roleId: BigInt(5) }];
        return [];
      });
      mockPrisma.$queryRaw.mockResolvedValue([{ menu_id: BigInt(10) }]);

      await expect(
        service.assignMenus(BigInt(4), ["10"], normalUser),
      ).rejects.toThrow("无权操作拥有更高权限成员的角色");
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("非超管不能授予自身不具备的菜单权限", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(4),
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
      mockPrisma.$queryRaw.mockImplementation(async (sql: any) => {
        const text = Array.isArray(sql) ? sql.join(" ") : sql.strings.join(" ");
        if (text.includes("FROM sys_role")) return [{ role_id: BigInt(4) }];
        if (text.includes("FOR SHARE")) {
          return [{ menu_id: BigInt(10), permission: "system:user:add" }];
        }
        if (text.includes("DISTINCT m.permission")) {
          return [{ permission: "system:user:list" }];
        }
        return [];
      });

      await expect(
        service.assignMenus(BigInt(4), ["10"], normalUser),
      ).rejects.toThrow("不能授予自身不具备的权限");
      expect(mockPrisma.sysRoleMenu.createMany).not.toHaveBeenCalled();

      // 回归 #51：FOR SHARE 查询必须选出 permission，否则子集校验拿到的恒为
      // undefined，`missing` 永远为空，校验形同虚设。
      const shareCall = mockPrisma.$queryRaw.mock.calls.find(([sql]: any[]) =>
        sql.strings.join(" ").includes("FROM sys_menu"),
      )!;
      const shareSql = (shareCall[0] as { strings: string[] }).strings.join(" ");
      expect(shareSql).toMatch(/SELECT\s+menu_id\s*,\s*permission/);
    });

    /**
     * 为非超管菜单授权用例准备数据库替身
     *
     * 目标角色设置为无成员，避免成员层级校验干扰；
     * 操作者自身角色为 2，可见菜单由 visibleMenus 指定。
     */
    function mockNormalUserAssign(
      menuRows: Array<{
        menu_id: bigint;
        permission: string | null;
        creator_id: bigint | null;
      }>,
      visibleMenus: Array<{ menuId: bigint }> = [],
    ) {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(4),
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(async (args: any) => {
        const where = args?.where ?? {};
        // 目标角色无成员：成员层级校验直接通过
        if (where.roleId === BigInt(4)) return [];
        // 操作者自身拥有角色 2
        if (where.userId === BigInt(2)) return [{ roleId: BigInt(2) }];
        return [];
      });
      mockPrisma.sysRoleMenu.findMany.mockResolvedValue(visibleMenus);
      mockPrisma.$queryRaw.mockImplementation(async (sql: any) => {
        const text = Array.isArray(sql)
          ? sql.join(" ")
          : sql.strings.join(" ");
        if (text.includes("FROM sys_role")) return [{ role_id: BigInt(4) }];
        if (text.includes("FOR SHARE")) return menuRows;
        if (text.includes("DISTINCT m.permission")) return [];
        return [];
      });
      mockPrisma.$transaction.mockImplementation(
        async (fn: any) => fn(mockPrisma),
      );
    }

    it("非超管不能分配他人创建且自身不可见的菜单", async () => {
      mockNormalUserAssign([
        { menu_id: BigInt(10), permission: null, creator_id: BigInt(9) },
      ]);

      await expect(
        service.assignMenus(BigInt(4), ["10"], normalUser),
      ).rejects.toThrow("不能分配自己未创建或不可见的菜单");
      expect(mockPrisma.sysRoleMenu.createMany).not.toHaveBeenCalled();
    });

    it("非超管可以分配自己创建的菜单", async () => {
      mockNormalUserAssign([
        { menu_id: BigInt(10), permission: null, creator_id: BigInt(2) },
      ]);

      await expect(
        service.assignMenus(BigInt(4), ["10"], normalUser),
      ).resolves.toEqual({ success: true });
      expect(mockPrisma.sysRoleMenu.createMany).toHaveBeenCalledWith({
        data: [{ roleId: BigInt(4), menuId: BigInt(10) }],
      });
    });

    it("非超管可以分配已授权给自身角色的菜单", async () => {
      mockNormalUserAssign(
        [
          { menu_id: BigInt(10), permission: null, creator_id: BigInt(9) },
        ],
        [{ menuId: BigInt(10) }],
      );

      await expect(
        service.assignMenus(BigInt(4), ["10"], normalUser),
      ).resolves.toEqual({ success: true });
      expect(mockPrisma.sysRoleMenu.findMany).toHaveBeenCalledWith({
        where: {
          roleId: { in: [BigInt(2)] },
          menuId: { in: [BigInt(10)] },
        },
        select: { menuId: true },
      });
    });
  });

  describe("assignDepts 授权保护", () => {
    it("非超管不能给自己所属角色分配部门", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({ roleId: BigInt(2) });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: BigInt(2) },
      ]);

      await expect(
        service.assignDepts(BigInt(2), ["10"], normalUser),
      ).rejects.toThrow("不能修改自己所属角色");
    });

    it("非超管不能修改系统内置角色的部门", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(3),
        isSystem: true,
        dataScope: 2,
      });

      await expect(
        service.assignDepts(BigInt(3), ["10"], normalUser),
      ).rejects.toThrow("无权修改系统内置角色");
    });

    it("非超管不能修改成员拥有更高权限的角色部门", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(4),
        isSystem: false,
        dataScope: 2,
      });
      mockPrisma.sysUserRole.findMany.mockImplementation(async (args: any) => {
        const where = args?.where ?? {};
        if (where.userId === BigInt(2) && where.roleId === BigInt(4)) return [];
        if (where.userId === BigInt(2)) return [{ roleId: BigInt(2) }];
        if (where.roleId === BigInt(4)) return [{ userId: BigInt(9) }];
        if (where.userId?.in)
          return [{ roleId: BigInt(2) }, { roleId: BigInt(5) }];
        return [];
      });

      await expect(
        service.assignDepts(BigInt(4), ["10"], normalUser),
      ).rejects.toThrow("无权操作拥有更高权限成员的角色");
      expect(mockPrisma.$transaction).not.toHaveBeenCalled();
    });

    it("非超管不能分配超出自身数据权限范围的部门", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        dataScope: 2,
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(99), status: 1 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      mockCacheHelper.getOrSetVersioned.mockImplementation(
        async (
          key: string,
          _versionKey: string,
          factory: () => Promise<unknown>,
        ) => {
          if (key.startsWith("cache:datascope:")) {
            return { dataScope: 3, deptIds: [] };
          }
          return factory();
        },
      );

      await expect(
        service.assignDepts(BigInt(2), ["99"], normalUser),
      ).rejects.toThrow("数据权限范围");
      expect(mockPrisma.sysRoleDept.createMany).not.toHaveBeenCalled();
    });

    it("校验多个部门时只解析一次数据权限（避免循环内 N+1）", async () => {
      mockPrisma.sysRole.findUnique.mockResolvedValue({
        roleId: BigInt(2),
        dataScope: 2,
        isSystem: false,
      });
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(10), status: 1 },
        { deptId: BigInt(11), status: 1 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      mockCacheHelper.getOrSetVersioned.mockImplementation(
        async (
          key: string,
          _versionKey: string,
          factory: () => Promise<unknown>,
        ) => {
          if (key.startsWith("cache:datascope:")) {
            return { dataScope: 2, deptIds: ["10", "11"] };
          }
          return factory();
        },
      );
      const tx = {
        $queryRaw: vi
          .fn()
          .mockResolvedValue([{ dept_id: BigInt(10) }, { dept_id: BigInt(11) }]),
        sysRoleDept: {
          deleteMany: vi.fn(),
          createMany: vi.fn(),
          findMany: mockPrisma.sysRoleDept.findMany,
        },
        sysDept: { findMany: mockPrisma.sysDept.findMany },
      };
      mockPrisma.$transaction.mockImplementation(async (fn: any) => fn(tx));

      await service.assignDepts(BigInt(2), ["10", "11"], normalUser);

      const scopeResolutions =
        mockCacheHelper.getOrSetVersioned.mock.calls.filter(([key]) =>
          String(key).startsWith("cache:datascope:"),
        );
      expect(scopeResolutions).toHaveLength(1);
    });
  });

  describe("removeDeptGrants", () => {
    it("应查询受影响角色（去重）并删除部门授权", async () => {
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([
        { role: { roleName: "运营" } },
        { role: { roleName: "审计" } },
        { role: { roleName: "运营" } },
      ]);
      mockPrisma.sysRoleDept.deleteMany.mockResolvedValue({ count: 2 });

      const names = await service.removeDeptGrants(mockPrisma as any, 7n);

      expect(mockPrisma.sysRoleDept.findMany).toHaveBeenCalledWith({
        where: { deptId: 7n, role: { deletedAt: null } },
        select: { role: { select: { roleName: true } } },
      });
      expect(mockPrisma.sysRoleDept.deleteMany).toHaveBeenCalledWith({
        where: { deptId: 7n },
      });
      expect(names).toEqual(["运营", "审计"]);
    });
  });
});

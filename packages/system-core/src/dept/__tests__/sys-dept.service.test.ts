/**
 * @file 部门管理服务单元测试
 *
 * 测试 SysDeptService 的业务逻辑：
 * - 部门树构建（扁平列表 -> 嵌套树）
 * - 创建部门（自动生成 ancestors 路径）
 * - 更新和逻辑删除部门
 * - 数据权限范围过滤（buildDataScopeFilter）
 */

import { SysDeptService } from "../sys-dept.service";
import type { CurrentUser } from "@uniplate/server-core";
import { buildDataScopeFilter } from "../../rbac/data-scope";
import {
  DEPT_OPTION_SELECT,
  DEPT_SELECT,
  type DeptOptionSelectRow,
  type DeptSelectRow,
} from "../dept-read-model";
import { BadRequestException, ConflictException } from "@nestjs/common";

const mockPrisma = {
  sysDept: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    count: vi.fn(),
  },
  sysUser: {
    count: vi.fn(),
  },
  sysUserRole: {
    findMany: vi.fn(),
  },
  sysRole: {
    findMany: vi.fn(),
  },
  sysRoleDept: {
    findMany: vi.fn(),
  },
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  $transaction: vi.fn(),
};

const mockCache = {
  getOrSet: vi.fn((_key: string, factory: () => Promise<any>) => factory()),
  getOrSetVersioned: vi.fn(
    (_key: string, _versionKey: string, factory: () => Promise<any>) =>
      factory(),
  ),
  invalidateFor: vi.fn(),
  clearAllPermissionCache: vi.fn(),
  clearUserPermissionCache: vi.fn(),
};

const mockRoleService = {
  removeDeptGrants: vi.fn().mockResolvedValue([]),
};

const mockSensitiveAudit = {
  record: vi.fn().mockResolvedValue(undefined),
};

/** 超管操作者 */
const adminUser: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "管理员",
  userType: "admin",
  isAdmin: true,
  deptId: "1",
  roleIds: ["1"],
  status: 1,
};

/** 本部门数据权限（scope=3）的非超管 */
const deptManager: CurrentUser = {
  ...adminUser,
  id: "42",
  username: "manager",
  isAdmin: false,
  deptId: "2",
  roleIds: ["2"],
};

/** 构造一条 DEPT_SELECT 查询结果 */
function deptRow(overrides: Partial<DeptSelectRow> = {}): DeptSelectRow {
  const time = new Date("2026-01-01T00:00:00.000Z");
  return {
    deptId: 1n,
    parentId: 0n,
    ancestors: "0",
    deptName: "总部",
    orderNum: 0,
    leaderName: null,
    phone: null,
    email: null,
    status: 1,
    creatorId: null,
    createTime: time,
    updaterId: null,
    updateTime: time,
    deletedAt: null,
    ...overrides,
  };
}

/** 构造一条 DEPT_OPTION_SELECT 查询结果 */
function deptOptionRow(
  overrides: Partial<DeptOptionSelectRow> = {},
): DeptOptionSelectRow {
  return {
    deptId: 1n,
    deptName: "总部",
    parentId: 0n,
    ...overrides,
  };
}

describe("SysDeptService", () => {
  let service: SysDeptService;

  beforeEach(() => {
    service = new SysDeptService(
      mockPrisma as any,
      mockCache as any,
      mockCache as any,
      mockRoleService as any,
      mockSensitiveAudit as any,
    );
    vi.clearAllMocks();
    mockPrisma.$transaction.mockImplementation((fn: any) => fn(mockPrisma));
  });

  describe("list", () => {
    it("应将扁平部门列表构建为树形结构", async () => {
      const depts = [
        deptRow({ deptId: 1n, deptName: "Company" }),
        deptRow({ deptId: 2n, parentId: 1n, deptName: "IT" }),
        deptRow({ deptId: 3n, parentId: 1n, deptName: "HR" }),
      ];
      mockPrisma.sysDept.findMany.mockResolvedValue(depts);

      const result = await service.list(adminUser);

      expect(result).toHaveLength(1);
      expect(result[0]?.children).toHaveLength(2);
    });

    it("变更部门后应同时失效树与扁平缓存", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 1 });

      await service.create({ deptName: "Root" }, adminUser);

      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "dept",
        fields: ["tree"],
      });
    });

    it("listOptions 非超管应仅返回数据范围内部门及其祖先", async () => {
      mockPrisma.sysDept.findMany.mockResolvedValue([
        deptOptionRow({ deptId: 1n, deptName: "总部" }),
        deptOptionRow({ deptId: 2n, deptName: "研发", parentId: 1n }),
        deptOptionRow({ deptId: 3n, deptName: "市场", parentId: 1n }),
      ]);
      mockCache.getOrSetVersioned.mockImplementation(
        (key: string, _versionKey: string, factory: () => Promise<any>) =>
          key === "cache:datascope:42"
            ? Promise.resolve({ dataScope: 3, deptIds: [] })
            : factory(),
      );

      const user: CurrentUser = {
        id: "42",
        username: "manager",
        nickname: "Manager",
        userType: "admin",
        isAdmin: false,
        deptId: "2",
        roleIds: ["2"],
        status: 1,
      };

      const result = await service.listOptions(user);

      expect(result).toHaveLength(1);
      expect(result[0]?.deptName).toBe("总部");
      expect(result[0]?.children.map((d: any) => d.deptName)).toEqual(["研发"]);
    });

    it("listOptions 应返回轻量部门树", async () => {
      mockPrisma.sysDept.findMany.mockResolvedValue([
        deptOptionRow({ deptId: 1n, deptName: "总部" }),
        deptOptionRow({ deptId: 2n, deptName: "研发", parentId: 1n }),
      ]);

      const result = await service.listOptions(adminUser);

      expect(result).toHaveLength(1);
      expect(result[0]?.children).toHaveLength(1);
      expect(mockPrisma.sysDept.findMany).toHaveBeenCalledWith({
        where: { status: 1 },
        select: DEPT_OPTION_SELECT,
        orderBy: [{ orderNum: "asc" }, { deptId: "asc" }],
      });
    });

    it("应按 orderNum 升序排列", async () => {
      mockPrisma.sysDept.findMany.mockResolvedValue([]);
      await service.list(adminUser);
      expect(mockPrisma.sysDept.findMany).toHaveBeenCalledWith({
        select: DEPT_SELECT,
        orderBy: [{ orderNum: "asc" }, { deptId: "asc" }],
      });
    });
  });

  describe("create", () => {
    it("有父部门时应正确设置 ancestors 路径", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.findUnique.mockResolvedValue({ ancestors: "0", status: 1 });
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 1 });
      await service.create({ deptName: "IT", parentId: "1" }, adminUser);
      const callArgs = mockPrisma.sysDept.create.mock.calls[0]?.[0];
      expect(callArgs.data.ancestors).toBe("0,1");
    });

    it("创建前应获取部门树事务锁", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 1 });
      await service.create({ deptName: "Root" }, adminUser);
      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
    });

    it("无父部门时 ancestors 应为 0", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 1 });
      await service.create({ deptName: "Root" }, adminUser);
      const callArgs = mockPrisma.sysDept.create.mock.calls[0]?.[0];
      expect(callArgs.data.ancestors).toBe("0");
    });

    it("父部门 ID 带前导零时应规范化 ancestors 与 parentId", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.findUnique.mockResolvedValue({ ancestors: "0,005", status: 1 });
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 8 });

      await service.create({ deptName: "IT", parentId: "007" }, adminUser);

      const callArgs = mockPrisma.sysDept.create.mock.calls[0]?.[0];
      expect(callArgs.data.parentId).toBe(BigInt(7));
      expect(callArgs.data.ancestors).toBe("0,5,7");
    });

    it("同级部门名称重复时应抛出 BadRequestException", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue({ deptId: 99 });
      await expect(
        service.create({ deptName: "IT", parentId: "1" }, adminUser),
      ).rejects.toThrow("同级部门名称已存在");
    });

    it("父部门已停用时应拒绝创建子部门", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        ancestors: "0",
        status: 0,
      });

      await expect(
        service.create({ deptName: "IT", parentId: "7" }, adminUser),
      ).rejects.toThrow("父部门已停用");
    });

    it("父部门不存在时应抛出 BadRequestException", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.findUnique.mockResolvedValue(null);
      await expect(
        service.create({ deptName: "IT", parentId: "999" }, adminUser),
      ).rejects.toThrow("父部门不存在");
    });

    it("应使用默认值填充可选字段", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 1 });
      await service.create({ deptName: "Test" }, adminUser);
      const callArgs = mockPrisma.sysDept.create.mock.calls[0]?.[0];
      expect(callArgs.data.orderNum).toBe(0);
      expect(callArgs.data.status).toBe(1);
    });
  });

  describe("update", () => {
    beforeEach(() => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(1),
        ancestors: "0",
      });
      // 行锁查询（SELECT status ... FOR UPDATE）默认返回启用状态
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
    });

    it("有子部门时应拒绝停用", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(1),
        status: 1,
      });
      mockPrisma.sysDept.count.mockResolvedValue(2);

      await expect(
        service.update(BigInt(1), { status: 0 }, adminUser),
      ).rejects.toThrow("不能停用该部门");
    });

    it("并发启用后应基于锁内最新状态拦截停用", async () => {
      // 事务外预读为停用，拿锁时已被并发请求启用
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(1),
        status: 0,
      });
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
      mockPrisma.sysDept.count.mockResolvedValue(2);

      await expect(
        service.update(BigInt(1), { status: 0 }, adminUser),
      ).rejects.toThrow("有 2 个子部门，不能停用该部门");
      expect(mockPrisma.sysDept.update).not.toHaveBeenCalled();
    });

    it("锁内状态由启用变为停用时应按新值失效结构缓存", async () => {
      // 事务外预读为停用，拿锁时已被并发请求启用
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(1),
        status: 0,
      });
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
      mockPrisma.sysDept.count.mockResolvedValue(0);
      mockPrisma.sysUser.count.mockResolvedValue(0);
      mockPrisma.sysDept.update.mockResolvedValue({});
      mockCache.invalidateFor.mockClear();

      await service.update(BigInt(1), { status: 0 }, adminUser);

      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "dept",
        id: BigInt(1),
        fields: ["structure"],
      });
    });

    it("有用户绑定时应拒绝停用", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(1),
        status: 1,
      });
      mockPrisma.sysDept.count.mockResolvedValue(0);
      mockPrisma.sysUser.count.mockResolvedValue(3);

      await expect(
        service.update(BigInt(1), { status: 0 }, adminUser),
      ).rejects.toThrow("有 3 个用户绑定此部门，不能停用该部门");
    });

    it("应按 ID 更新部门", async () => {
      mockPrisma.sysDept.update.mockResolvedValue({});
      await service.update(BigInt(1), { deptName: "New Name" }, adminUser);
      const callArgs = mockPrisma.sysDept.update.mock.calls[0]?.[0];
      expect(callArgs.where).toEqual({ deptId: BigInt(1) });
      expect(callArgs.data.deptName).toBe("New Name");
    });

    it("不能将部门设为自身的子部门", async () => {      await expect(
        service.update(BigInt(1), { parentId: "1" }, adminUser),
      ).rejects.toThrow("不能将部门设为自身的子部门");
    });

    it("父部门 ID 带前导零时更新 ancestors 应规范化", async () => {
      mockPrisma.sysDept.findUnique
        .mockResolvedValueOnce({ deptId: BigInt(1), ancestors: "0" })
        .mockResolvedValueOnce({ ancestors: "0,005", status: 1 });
      mockPrisma.sysDept.update.mockResolvedValue({});
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);

      await service.update(BigInt(1), { parentId: "007" }, adminUser);

      const callArgs = mockPrisma.sysDept.update.mock.calls[0]?.[0];
      expect(callArgs.data.parentId).toBe(BigInt(7));
      expect(callArgs.data.ancestors).toBe("0,5,7");
    });

    it("新父部门已停用时应拒绝移动", async () => {
      mockPrisma.sysDept.findUnique
        .mockResolvedValueOnce({ deptId: BigInt(1), ancestors: "0" })
        .mockResolvedValueOnce({ ancestors: "0", status: 0 });

      await expect(
        service.update(BigInt(1), { parentId: "7" }, adminUser),
      ).rejects.toThrow("父部门已停用");
    });

    it("新父部门不存在时应抛出 BadRequestException", async () => {
      mockPrisma.sysDept.findUnique
        .mockResolvedValueOnce({ deptId: BigInt(1), ancestors: "0" })
        .mockResolvedValueOnce(null);
      await expect(
        service.update(BigInt(1), { parentId: "999" }, adminUser),
      ).rejects.toThrow("父部门不存在");
    });

    it("不能将部门移到自己的子部门下", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({ ancestors: "0,1", status: 1 });
      await expect(
        service.update(BigInt(1), { parentId: "2" }, adminUser),
      ).rejects.toThrow("不能将部门移到自己的子部门下");
    });

    it("parentId 变更时应调用 updateChildAncestors", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({ ancestors: "0", status: 1 });
      mockPrisma.sysDept.update.mockResolvedValue({});
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
      mockPrisma.sysDept.findMany.mockResolvedValue([]);
      await service.update(BigInt(2), { parentId: "1" }, adminUser);
      const lockIndex = mockPrisma.$queryRaw.mock.calls.findIndex((call) =>
        (call[0] as string[]).join("").includes("pg_advisory_xact_lock"),
      );
      expect(lockIndex).toBeGreaterThanOrEqual(0);
      const lockOrder =
        mockPrisma.$queryRaw.mock.invocationCallOrder[lockIndex];
      const parentLookupOrder =
        mockPrisma.sysDept.findUnique.mock.invocationCallOrder[1];
      if (lockOrder === undefined || parentLookupOrder === undefined) {
        throw new Error("缺少加锁或父部门查询的调用顺序");
      }
      expect(lockOrder).toBeLessThan(parentLookupOrder);
      expect(mockPrisma.sysDept.update).toHaveBeenCalled();
      expect(mockCache.invalidateFor).toHaveBeenCalled();
    });

    it("纯字段更新不应让全站权限缓存失效", async () => {
      mockCache.invalidateFor.mockClear();
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.update.mockResolvedValue({});

      await service.update(BigInt(1), { deptName: "研发中心" }, adminUser);

      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "dept",
        id: BigInt(1),
        fields: ["name"],
      });
      // 改名/排序/联系方式不改变任何人的数据范围，不应全局失效
      expect(mockCache.clearAllPermissionCache).not.toHaveBeenCalled();
    });

    it("纯字段更新也应走同一事务并持有部门树锁", async () => {
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.update.mockResolvedValue({});
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);

      await service.update(BigInt(1), { deptName: "研发中心" }, adminUser);

      // 不允许再存在绕过事务/锁的第二条路径
      expect(mockPrisma.$transaction).toHaveBeenCalled();
      const lockIndex = mockPrisma.$queryRaw.mock.calls.findIndex((call) =>
        (call[0] as string[]).join("").includes("pg_advisory_xact_lock"),
      );
      expect(lockIndex).toBeGreaterThanOrEqual(0);
    });

    it("parentId 变更后仍应清理数据权限缓存", async () => {
      mockCache.invalidateFor.mockClear();
      mockCache.clearAllPermissionCache.mockClear();
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        ancestors: "0",
        status: 1,
      });
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.update.mockResolvedValue({});
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
      mockPrisma.sysDept.findMany.mockResolvedValue([]);

      await service.update(BigInt(1), { parentId: "2" }, adminUser);

      // 部门树结构变化会影响 scope=4 的可见范围，必须失效
      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "dept",
        id: BigInt(1),
        fields: ["structure"],
      });
    });
  });

  describe("remove", () => {
    beforeEach(() => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({ deptId: BigInt(1) });
      mockPrisma.$queryRaw.mockResolvedValue([{ dept_id: BigInt(1) }]);
    });

    it("应逻辑删除部门", async () => {
      mockPrisma.sysDept.count.mockResolvedValue(0);
      mockPrisma.sysUser.count.mockResolvedValue(0);
      mockPrisma.sysDept.update.mockResolvedValue({});
      mockRoleService.removeDeptGrants.mockResolvedValue([]);
      await service.remove(BigInt(1), adminUser);
      expect(mockPrisma.sysDept.update).toHaveBeenCalledWith({
        where: { deptId: BigInt(1) },
        data: { deletedAt: expect.any(Date) },
      });
      // sysRoleDept 的清理由 role 域属主方法在同事务内完成
      expect(mockRoleService.removeDeptGrants).toHaveBeenCalledWith(
        mockPrisma,
        BigInt(1),
      );
      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "dept",
        id: BigInt(1),
        fields: ["structure"],
      });
    });

    it("应返回受影响的自定义数据权限角色", async () => {
      mockPrisma.sysDept.count.mockResolvedValue(0);
      mockPrisma.sysUser.count.mockResolvedValue(0);
      mockPrisma.sysDept.update.mockResolvedValue({ deptId: BigInt(1) });
      mockRoleService.removeDeptGrants.mockResolvedValue(["运营", "审计"]);

      const result = await service.remove(BigInt(1), adminUser);

      expect(result.affectedRoleCount).toBe(2);
      expect(result.affectedRoleNames).toEqual(["运营", "审计"]);
      expect(mockRoleService.removeDeptGrants).toHaveBeenCalledWith(
        mockPrisma,
        BigInt(1),
      );
    });

    it("有子部门时应拒绝删除", async () => {
      mockPrisma.sysDept.count.mockResolvedValue(2);
      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "有 2 个子部门",
      );
    });

    it("有用户绑定时应拒绝删除", async () => {
      mockPrisma.sysDept.count.mockResolvedValue(0);
      mockPrisma.sysUser.count.mockResolvedValue(3);
      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "有 3 个用户绑定此部门",
      );
    });

    it("应在事务内先锁部门行再复查用户绑定", async () => {
      mockPrisma.sysDept.count.mockResolvedValue(0);
      mockPrisma.sysUser.count.mockResolvedValue(1);

      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "有 1 个用户绑定此部门",
      );

      const lockIndex = mockPrisma.$queryRaw.mock.calls.findIndex((call) =>
        (call[0] as string[]).join("").includes("FOR UPDATE"),
      );
      expect(lockIndex).toBeGreaterThanOrEqual(0);
      const lockOrder =
        mockPrisma.$queryRaw.mock.invocationCallOrder[lockIndex];
      const userCountOrder = mockPrisma.sysUser.count.mock.invocationCallOrder[0];
      if (lockOrder === undefined || userCountOrder === undefined) {
        throw new Error("缺少加锁或用户计数查询的调用顺序");
      }
      expect(lockOrder).toBeLessThan(userCountOrder);
      expect(mockPrisma.sysDept.update).not.toHaveBeenCalled();
    });
  });

  describe("部门写接口数据范围", () => {
    beforeEach(() => {
      mockCache.getOrSetVersioned.mockImplementation(
        (key: string, _versionKey: string, factory: () => Promise<any>) =>
          key.startsWith("cache:datascope:")
            ? Promise.resolve({ dataScope: 3, deptIds: [] })
            : factory(),
      );
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 3 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([]);
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
    });

    it("非超管不能创建顶级部门", async () => {
      await expect(
        service.create({ deptName: "新顶级" }, deptManager),
      ).rejects.toThrow("仅超级管理员可创建顶级部门");
      expect(mockPrisma.sysDept.create).not.toHaveBeenCalled();
    });

    it("非超管不能在范围外部门下创建子部门", async () => {
      await expect(
        service.create({ deptName: "越权", parentId: "3" }, deptManager),
      ).rejects.toThrow("无权创建");
      expect(mockPrisma.sysDept.create).not.toHaveBeenCalled();
    });

    it("非超管不能更新范围外部门", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(3),
        ancestors: "0,1",
      });
      await expect(
        service.update(BigInt(3), { deptName: "越权" }, deptManager),
      ).rejects.toThrow("无权更新");
    });

    it("非超管不能把部门移出自身数据范围", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(2),
        ancestors: "0,1",
      });
      await expect(
        service.update(BigInt(2), { parentId: "3" }, deptManager),
      ).rejects.toThrow("无权更新");
    });

    it("非超管不能删除范围外部门", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(3),
        ancestors: "0,1",
      });
      await expect(service.remove(BigInt(3), deptManager)).rejects.toThrow(
        "无权删除",
      );
    });

    it("拿锁后应按事务内角色重新校验创建范围", async () => {
      // 事务外缓存仍允许父部门 3，事务内角色已变为本部门范围（仅 deptId=2）
      mockCache.getOrSetVersioned.mockImplementation(
        (key: string, _versionKey: string, factory: () => Promise<any>) =>
          key.startsWith("cache:datascope:")
            ? Promise.resolve({ dataScope: 2, deptIds: ["3"] })
            : factory(),
      );
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 3 },
      ]);
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await expect(
        service.create({ deptName: "越权", parentId: "3" }, deptManager),
      ).rejects.toThrow("无权创建");
      expect(mockPrisma.sysDept.create).not.toHaveBeenCalled();
      // 事务内复查在部门树锁之后
      const lockIndex = mockPrisma.$queryRaw.mock.calls.findIndex((call) =>
        (call[0] as string[]).join("").includes("pg_advisory_xact_lock"),
      );
      expect(lockIndex).toBeGreaterThanOrEqual(0);
      const lockOrder = mockPrisma.$queryRaw.mock.invocationCallOrder[lockIndex];
      const roleQueryOrder =
        mockPrisma.sysUserRole.findMany.mock.invocationCallOrder[0];
      if (lockOrder === undefined || roleQueryOrder === undefined) {
        throw new Error("缺少加锁或角色查询的调用顺序");
      }
      expect(lockOrder).toBeLessThan(roleQueryOrder);
    });

    it("非超管在事务内部门范围内仍可创建子部门", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 3 },
      ]);
      mockPrisma.$queryRaw.mockResolvedValue([]);
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        ancestors: "0",
        status: 1,
      });
      mockPrisma.sysDept.create.mockResolvedValue({ deptId: 9n });

      await service.create({ deptName: "研发", parentId: "2" }, deptManager);

      expect(mockPrisma.sysDept.create).toHaveBeenCalled();
    });

    it("部门移出数据范围后即使缓存未失效也应按事务内 ancestors 拒绝更新", async () => {
      // 缓存仍认为部门 3 位于本部门 2 的子树下（scope=4）
      mockCache.getOrSetVersioned.mockImplementation(
        (key: string, _versionKey: string, factory: () => Promise<any>) => {
          if (key.startsWith("cache:datascope:")) {
            return Promise.resolve({ dataScope: 4, deptIds: [] });
          }
          if (key === "cache:depts:flat") {
            return Promise.resolve([
              { deptId: "2", ancestors: "0" },
              { deptId: "3", ancestors: "0,2" },
            ]);
          }
          return factory();
        },
      );
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(3),
        deptName: "市场",
        parentId: BigInt(2),
        ancestors: "0,2",
        status: 1,
      });
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
      // 并发管理员已把部门 3 移到部门 5 下
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 4 },
      ]);
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(2), ancestors: "0" },
        { deptId: BigInt(3), ancestors: "0,5" },
      ]);

      await expect(
        service.update(BigInt(3), { deptName: "越权改名" }, deptManager),
      ).rejects.toThrow("无权更新");
      expect(mockPrisma.sysDept.update).not.toHaveBeenCalled();
    });

    it("新父部门移出数据范围后应按事务内范围拒绝移动", async () => {
      // 缓存允许操作者（scope=2）使用部门 2 与 3
      mockCache.getOrSetVersioned.mockImplementation(
        (key: string, _versionKey: string, factory: () => Promise<any>) =>
          key.startsWith("cache:datascope:")
            ? Promise.resolve({ dataScope: 2, deptIds: ["2", "3"] })
            : factory(),
      );
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(2),
        deptName: "研发",
        parentId: BigInt(1),
        ancestors: "0,1",
        status: 1,
      });
      mockPrisma.sysDept.findFirst.mockResolvedValue(null);
      mockPrisma.$queryRaw.mockResolvedValue([{ status: 1 }]);
      // 并发管理员已收回部门 3 的自定义数据权限
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 2 },
      ]);
      mockPrisma.sysRoleDept.findMany.mockResolvedValue([
        { deptId: BigInt(2) },
      ]);

      await expect(
        service.update(BigInt(2), { parentId: "3" }, deptManager),
      ).rejects.toThrow("无权更新");
      expect(mockPrisma.sysDept.update).not.toHaveBeenCalled();
    });

    it("删除前应按事务内范围复查，缓存过期时拒绝越权删除", async () => {
      mockCache.getOrSetVersioned.mockImplementation(
        (key: string, _versionKey: string, factory: () => Promise<any>) => {
          if (key.startsWith("cache:datascope:")) {
            return Promise.resolve({ dataScope: 4, deptIds: [] });
          }
          if (key === "cache:depts:flat") {
            return Promise.resolve([
              { deptId: "2", ancestors: "0" },
              { deptId: "3", ancestors: "0,2" },
            ]);
          }
          return factory();
        },
      );
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        deptId: BigInt(3),
        ancestors: "0,2",
      });
      mockPrisma.$queryRaw.mockResolvedValue([{ dept_id: BigInt(3) }]);
      mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: BigInt(2) }]);
      mockPrisma.sysRole.findMany.mockResolvedValue([
        { roleId: BigInt(2), dataScope: 4 },
      ]);
      mockPrisma.sysDept.findMany.mockResolvedValue([
        { deptId: BigInt(2), ancestors: "0" },
        { deptId: BigInt(3), ancestors: "0,5" },
      ]);

      await expect(service.remove(BigInt(3), deptManager)).rejects.toThrow(
        "无权删除",
      );
      expect(mockPrisma.sysDept.update).not.toHaveBeenCalled();
    });

    it("list 非超管应仅返回可见部门及其祖先", async () => {
      mockPrisma.sysDept.findMany.mockResolvedValue([
        deptRow({ deptId: 1n, deptName: "总部" }),
        deptRow({ deptId: 2n, parentId: 1n, deptName: "研发" }),
        deptRow({ deptId: 3n, parentId: 1n, deptName: "市场" }),
      ]);

      const result = await service.list(deptManager);

      expect(result).toHaveLength(1);
      expect(result[0]!.deptName).toBe("总部");
      expect(result[0]!.children!.map((d) => d.deptName)).toEqual(["研发"]);
    });
  });

  describe("数据权限范围", () => {
    const user: CurrentUser = {
      id: "1",
      deptId: "10",
      username: "admin",
      nickname: "Admin",
      userType: "admin",
      isAdmin: false,
      roleIds: ["1"],
      status: 1,
    };

    it("应返回全部数据权限（level 1）", () => {
      const filter = buildDataScopeFilter(user, 1);
      expect(filter).toEqual({});
    });

    it("应返回本部门数据权限（level 3）", () => {
      const filter = buildDataScopeFilter(user, 3);
      expect(filter).toEqual({ deptId: { in: [BigInt(10)] } });
    });

    it("应返回本部门及以下数据权限（level 4）", () => {
      const allDepts = [
        { deptId: BigInt(10), ancestors: "0" },
        { deptId: BigInt(11), ancestors: "0,10" },
        { deptId: BigInt(12), ancestors: "0,10,11" },
        { deptId: BigInt(20), ancestors: "0,5" },
      ];
      const filter = buildDataScopeFilter(user, 4, undefined, allDepts);
      expect(filter.deptId!.in).toContainEqual(BigInt(10));
      expect(filter.deptId!.in).toContainEqual(BigInt(11));
      expect(filter.deptId!.in).toContainEqual(BigInt(12));
      expect(filter.deptId!.in).not.toContainEqual(BigInt(20));
    });

    it("应返回仅本人数据权限（level 5）", () => {
      const filter = buildDataScopeFilter(user, 5);
      expect(filter).toEqual({ userId: BigInt(1) });
    });
  });

  describe("revealSensitiveFields", () => {
    const requestInfo = {
      method: "GET",
      url: "/sys-depts/1/sensitive",
      ip: "127.0.0.1",
    };

    it("应返回范围内部门的敏感字段并写审计", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue({
        leaderName: "张三",
        phone: "13800138000",
        email: "dept@example.com",
      });

      const result = await service.revealSensitiveFields(
        1n,
        undefined,
        adminUser,
        requestInfo,
      );

      expect(result.fields).toEqual({
        phone: "13800138000",
        email: "dept@example.com",
      });
      expect(mockSensitiveAudit.record).toHaveBeenCalledWith(
        { scene: "dept-list", targetId: "1", fields: ["phone", "email"] },
        adminUser,
        requestInfo,
      );
    });

    it("不存在时返回 404 且不写审计", async () => {
      mockPrisma.sysDept.findUnique.mockResolvedValue(null);

      await expect(
        service.revealSensitiveFields(1n, undefined, adminUser, requestInfo),
      ).rejects.toThrow("部门不存在");
      expect(mockSensitiveAudit.record).not.toHaveBeenCalled();
    });
  });
});

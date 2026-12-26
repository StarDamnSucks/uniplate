/**
 * @file 菜单管理服务单元测试
 *
 * 测试 SysMenuService 的菜单树构建逻辑：
 * - 扁平菜单列表转换为嵌套树结构
 * - 仅查询未删除且启用的菜单
 */

import { SysMenuService } from "../sys-menu.service";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { CurrentUser } from "@uniplate/server-core";
import { MENU_SELECT, type MenuSelectRow } from "../menu-read-model";

/**
 * 构造一条 MENU_SELECT 查询结果
 *
 * 只覆盖用例关心的字段，其余用与数据库一致的默认值填充
 * （主键为 bigint、时间为 Date）。
 */
function menuRow(overrides: Partial<MenuSelectRow> = {}): MenuSelectRow {
  const time = new Date("2026-01-01T00:00:00.000Z");
  return {
    menuId: 1n,
    menuName: "菜单",
    menuType: 0,
    orderNum: 0,
    routerName: "",
    parentId: 0n,
    path: null,
    permission: null,
    metaInfo: "{}",
    status: 1,
    remark: null,
    creatorId: null,
    createTime: time,
    updaterId: null,
    updateTime: time,
    deletedAt: null,
    ...overrides,
  };
}

/** 提取 Prisma 模板 SQL 文本 */
function sqlText(sql: unknown): string {
  if (Array.isArray(sql)) return sql.join(" ");
  return (
    (sql as { strings?: readonly string[] } | undefined)?.strings?.join(" ") ?? ""
  );
}

/** 超管操作者 */
const adminUser: CurrentUser = {
  id: "1",
  username: "admin",
  nickname: "管理员",
  userType: "admin",
  isAdmin: true,
  deptId: null,
  roleIds: ["1"],
  status: 1,
};

/** 仅有菜单维护权限的非超管 */
const normalUser: CurrentUser = {
  ...adminUser,
  id: "2",
  username: "editor",
  isAdmin: false,
  roleIds: ["5"],
};

const mockPrisma = {
  $transaction: vi.fn((fn: any) => fn(mockPrisma)),
  $queryRaw: vi.fn(),
  sysMenu: {
    findMany: vi.fn(),
    findUnique: vi.fn(),
    count: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  sysRoleMenu: {
    count: vi.fn(),
    findMany: vi.fn(),
  },
  sysRole: {
    findMany: vi.fn(),
  },
  sysUserRole: {
    findMany: vi.fn(),
  },
};

const mockCache = {
  getOrSet: vi.fn((_key: string, factory: () => Promise<any>) => factory()),
  getOrSetVersioned: vi.fn(
    (_key: string, _versionKey: string, factory: () => Promise<any>) =>
      factory(),
  ),
  invalidate: vi.fn(),
  invalidateFor: vi.fn(),
  invalidateMenuCaches: vi.fn(),
  clearAllPermissionCache: vi.fn(),
};

describe("SysMenuService", () => {
  let service: SysMenuService;

  beforeEach(() => {
    service = new SysMenuService(
      mockPrisma as any,
      mockCache as any,
      mockCache as any,
    );
    vi.clearAllMocks();
    mockPrisma.$transaction.mockReset();
    mockPrisma.$transaction.mockImplementation((fn: any) => fn(mockPrisma));
    mockPrisma.sysRole.findMany.mockImplementation((args: any) =>
      Promise.resolve(
        (args?.where?.roleId?.in ?? []).map((roleId: bigint) => ({ roleId })),
      ),
    );
    mockPrisma.sysUserRole.findMany.mockResolvedValue([{ roleId: 5n }]);
  });

  describe("tree", () => {
    it("停用角色不应参与菜单授权", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", orderNum: 1 }),
      ]);
      mockPrisma.sysRole.findMany.mockResolvedValue([]);

      const result = await service.tree(undefined, {
        id: "1",
        username: "u",
        nickname: "U",
        userType: "admin",
        isAdmin: false,
        deptId: "1",
        roleIds: ["5"],
        status: 1,
      });

      expect(result).toEqual([]);
      expect(mockPrisma.sysRoleMenu.findMany).not.toHaveBeenCalled();
    });

    it("应将扁平菜单列表构建为树形结构", async () => {
      const menus = [
        menuRow({ menuId: 1n, menuName: "System" }),
        menuRow({ menuId: 2n, parentId: 1n, menuName: "Users" }),
        menuRow({ menuId: 3n, parentId: 1n, menuName: "Roles" }),
        menuRow({ menuId: 4n, menuName: "Monitor" }),
      ];
      mockPrisma.sysMenu.findMany.mockResolvedValue(menus);

      const result = await service.tree(undefined, adminUser);

      expect(result).toHaveLength(2);
      const systemMenu = result.find((m: any) => m.menuName === "System");
      expect(systemMenu).toBeDefined();
      expect(systemMenu!.children).toHaveLength(2);
    });

    it("无菜单时应返回空数组", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([]);
      const result = await service.tree(undefined, adminUser);
      expect(result).toEqual([]);
    });

    it("menuType=0 也应复用完整树缓存并只过滤返回结果", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", menuType: 0 }),
        menuRow({ menuId: 2n, parentId: 1n, menuName: "Users", menuType: 1 }),
      ]);

      const result = await service.tree({ menuType: 0 }, adminUser);

      // 缓存的是完整树（含停用节点），过滤在内存中做
      expect(mockCache.getOrSetVersioned).toHaveBeenCalled();
      expect(result).toHaveLength(1);
      expect(result[0]?.menuName).toBe("System");
      expect(result[0]?.children).toEqual([]);
    });

    it("应查询全部未删除菜单（停用/按钮在内存中过滤，避免父节点被过滤成孤儿）", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([]);
      await service.tree(undefined, adminUser);
      expect(mockPrisma.sysMenu.findMany).toHaveBeenCalledWith({
        select: MENU_SELECT,
        orderBy: [{ orderNum: "asc" }, { menuId: "asc" }],
      });
    });

    it("非管理员只返回角色被授权的菜单及其祖先", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", menuType: 0 }),
        menuRow({ menuId: 2n, parentId: 1n, menuName: "Users", menuType: 1 }),
        menuRow({ menuId: 3n, parentId: 1n, menuName: "Roles", menuType: 1 }),
        menuRow({ menuId: 4n, menuName: "Monitor", menuType: 0 }),
      ]);
      // 只授权子菜单 Users
      mockPrisma.sysRoleMenu.findMany.mockResolvedValue([{ menuId: 2n }]);

      const result = await service.tree(undefined, {
        id: "10",
        username: "viewer",
        nickname: "查看者",
        userType: "user",
        isAdmin: false,
        deptId: null,
        roleIds: ["5"],
        status: 1,
      });

      expect(result).toHaveLength(1);
      expect(result[0]?.menuName).toBe("System");
      expect(result[0]?.children.map((m) => m.menuName)).toEqual(["Users"]);
      expect(mockPrisma.sysRoleMenu.findMany).toHaveBeenCalledWith({
        where: { roleId: { in: [5n] } },
        select: { menuId: true },
      });
    });

    it("非管理员没有任何角色时返回空树", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([]);
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", menuType: 0 }),
      ]);

      const result = await service.tree(undefined, {
        id: "10",
        username: "viewer",
        nickname: "查看者",
        userType: "user",
        isAdmin: false,
        deptId: null,
        roleIds: [],
        status: 1,
      });

      expect(result).toEqual([]);
      expect(mockPrisma.sysRoleMenu.findMany).not.toHaveBeenCalled();
    });

    it("角色只授权父目录时保留父目录但清空子节点", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", menuType: 0 }),
        menuRow({ menuId: 2n, parentId: 1n, menuName: "Users", menuType: 1 }),
      ]);
      mockPrisma.sysRoleMenu.findMany.mockResolvedValue([{ menuId: 1n }]);

      const result = await service.tree(undefined, {
        id: "10",
        username: "viewer",
        nickname: "查看者",
        userType: "user",
        isAdmin: false,
        deptId: null,
        roleIds: ["5"],
        status: 1,
      });

      expect(result).toHaveLength(1);
      expect(result[0]?.menuName).toBe("System");
      expect(result[0]?.children).toEqual([]);
    });

    it("多角色时按角色菜单并集过滤", async () => {
      mockPrisma.sysUserRole.findMany.mockResolvedValue([
        { roleId: 5n },
        { roleId: 6n },
      ]);
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", menuType: 0 }),
        menuRow({ menuId: 2n, parentId: 1n, menuName: "Users", menuType: 1 }),
        menuRow({ menuId: 3n, parentId: 1n, menuName: "Roles", menuType: 1 }),
      ]);
      mockPrisma.sysRoleMenu.findMany.mockResolvedValue([
        { menuId: 2n },
        { menuId: 3n },
      ]);

      const result = await service.tree(undefined, {
        id: "10",
        username: "viewer",
        nickname: "查看者",
        userType: "user",
        isAdmin: false,
        deptId: null,
        roleIds: ["5", "6"],
        status: 1,
      });

      expect(result[0]?.children.map((m) => m.menuName)).toEqual([
        "Users",
        "Roles",
      ]);
      expect(mockPrisma.sysRoleMenu.findMany).toHaveBeenCalledWith({
        where: { roleId: { in: [5n, 6n] } },
        select: { menuId: true },
      });
    });

    it("管理员返回完整树", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", menuType: 0 }),
        menuRow({ menuId: 2n, parentId: 1n, menuName: "Users", menuType: 1 }),
      ]);

      const result = await service.tree(undefined, {
        id: "1",
        username: "admin",
        nickname: "管理员",
        userType: "admin",
        isAdmin: true,
        deptId: null,
        roleIds: ["1"],
        status: 1,
      });

      expect(result).toHaveLength(1);
      expect(result[0]?.children).toHaveLength(1);
      expect(mockPrisma.sysRoleMenu.findMany).not.toHaveBeenCalled();
    });
  });

  describe("listAll", () => {
    it("应返回包含停用菜单和按钮的完整树", async () => {
      mockPrisma.sysMenu.findMany.mockResolvedValue([
        menuRow({ menuId: 1n, menuName: "System", orderNum: 1 }),
        menuRow({
          menuId: 2n,
          parentId: 1n,
          menuName: "Delete",
          menuType: 2,
          orderNum: 2,
          status: 0,
        }),
      ]);

      const result = await service.listAll();

      expect(mockCache.getOrSetVersioned).toHaveBeenCalledWith(
        "cache:menus:all",
        "cache:menus:ver",
        expect.any(Function),
        600,
      );
      expect(mockPrisma.sysMenu.findMany).toHaveBeenCalledWith({
        select: MENU_SELECT,
        orderBy: [{ orderNum: "asc" }, { menuId: "asc" }],
      });
      expect(result).toHaveLength(1);
      expect(result[0]?.children).toHaveLength(1);
      expect(result[0]?.children[0]).toMatchObject({
        menuName: "Delete",
        menuType: 2,
        status: 0,
      });
    });
  });

  describe("create", () => {
    it("应创建顶级菜单（parentId=0）", async () => {
      mockPrisma.sysMenu.create.mockResolvedValue({ menuId: 1 });
      await service.create({ menuName: "System", parentId: "0" }, adminUser);
      const callArgs = mockPrisma.sysMenu.create.mock.calls[0]?.[0];
      expect(callArgs.data.parentId).toEqual(BigInt(0));
      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "menu",
        fields: ["tree"],
      });
    });

    it("权限标识重复时应映射为 ConflictException", async () => {
      mockPrisma.sysMenu.create.mockRejectedValue(
        Object.assign(new Error("Unique constraint"), { code: "P2002" }),
      );
      await expect(
        service.create(
          { menuName: "重复", permission: "system:user:add" },
          adminUser,
        ),
      ).rejects.toThrow("权限标识已存在");
    });

    it("应使用默认值填充可选字段", async () => {
      mockPrisma.sysMenu.create.mockResolvedValue({ menuId: 1 });
      await service.create({ menuName: "Test" }, adminUser);
      const callArgs = mockPrisma.sysMenu.create.mock.calls[0]?.[0];
      expect(callArgs.data.menuType).toBe(0);
      expect(callArgs.data.routerName).toBe("");
      expect(callArgs.data.metaInfo).toBe("{}");
      expect(callArgs.data.status).toBe(1);
    });

    it("非超管不能创建带权限标识的菜单", async () => {
      await expect(
        service.create(
          { menuName: "提权按钮", permission: "system:role:grant" },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.sysMenu.create).not.toHaveBeenCalled();
    });

    it("非超管创建菜单时不能设置路由路径、菜单类型、状态或元信息", async () => {
      const forbiddenPayloads = [
        { menuName: "越权路径", path: "/evil" },
        { menuName: "越权类型", menuType: 1 },
        { menuName: "越权状态", status: 0 },
        { menuName: "越权元信息", metaInfo: '{"icon":"shield"}' },
      ];
      for (const payload of forbiddenPayloads) {
        await expect(service.create(payload, normalUser)).rejects.toThrow(
          ForbiddenException,
        );
      }
      expect(mockPrisma.sysMenu.create).not.toHaveBeenCalled();
    });

    it("非超管可以创建仅含默认值的目录菜单", async () => {
      mockPrisma.sysMenu.create.mockResolvedValue({ menuId: 2 });
      await service.create(
        {
          menuName: "普通目录",
          menuType: 0,
          status: 1,
          path: null,
          metaInfo: "{}",
          parentId: "0",
        },
        normalUser,
      );
      expect(mockPrisma.sysMenu.create).toHaveBeenCalled();
    });

    it("父节点校验与创建应在同一树锁事务内完成", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        menuType: 0,
        status: 1,
      });
      mockPrisma.sysMenu.create.mockResolvedValue({ menuId: 2 });

      await service.create(
        { menuName: "子菜单", parentId: "1" },
        adminUser,
      );

      expect(mockPrisma.$transaction).toHaveBeenCalled();
      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(mockPrisma.sysMenu.findUnique).toHaveBeenCalledWith({
        where: { menuId: BigInt(1) },
      });
      expect(mockPrisma.sysMenu.create).toHaveBeenCalled();
    });

    it("不能将菜单创建到按钮类型父节点下", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        menuType: 2,
        status: 1,
      });

      await expect(
        service.create({ menuName: "子菜单", parentId: "1" }, adminUser),
      ).rejects.toThrow("按钮类型菜单不能作为父节点");
      expect(mockPrisma.sysMenu.create).not.toHaveBeenCalled();
    });
  });

  describe("update", () => {
    it("菜单不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue(null);
      await expect(
        service.update(BigInt(999), { menuName: "Test" }, adminUser),
      ).rejects.toThrow(NotFoundException);
    });

    it("不能将菜单设为自身的子菜单", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      await expect(
        service.update(BigInt(1), { parentId: "1" }, adminUser),
      ).rejects.toThrow("不能将菜单设为自身的子菜单");
    });

    it("父菜单不存在时应抛出 BadRequestException", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      // 递归 CTE 查不到任何祖先行，等价于目标父菜单不存在
      mockPrisma.$queryRaw.mockResolvedValue([]);
      await expect(
        service.update(BigInt(2), { parentId: "999" }, adminUser),
      ).rejects.toThrow("父菜单不存在");
    });

    it("不能把菜单移动到按钮类型节点下", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      mockPrisma.$queryRaw.mockResolvedValue([
        { menu_id: 999n, parent_id: 0n, menu_type: 2, status: 1, depth: 1, is_cycle: false },
      ]);
      await expect(
        service.update(BigInt(2), { parentId: "999" }, adminUser),
      ).rejects.toThrow("不能把菜单移动到按钮类型节点下");
    });

    it("不能把菜单移动到已停用的父菜单下", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      mockPrisma.$queryRaw.mockResolvedValue([
        { menu_id: 999n, parent_id: 0n, menu_type: 1, status: 0, depth: 1, is_cycle: false },
      ]);
      await expect(
        service.update(BigInt(2), { parentId: "999" }, adminUser),
      ).rejects.toThrow("不能把菜单移动到已停用的父菜单下");
    });

    it("不能将菜单移到自己的子孙菜单下", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      mockPrisma.$queryRaw.mockResolvedValue([
        { menu_id: 999n, parent_id: 2n, menu_type: 1, status: 1, depth: 1, is_cycle: false },
        { menu_id: 2n, parent_id: 1n, menu_type: 1, status: 1, depth: 2, is_cycle: false },
      ]);
      await expect(
        service.update(BigInt(2), { parentId: "999" }, adminUser),
      ).rejects.toThrow("不能将菜单移到自己的子孙菜单下");
    });

    it("祖先链达到深度上限时应拒绝而不是截断", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      // 64 行祖先 + 自身 = 65 层，超过上限
      mockPrisma.$queryRaw.mockResolvedValue(
        Array.from({ length: 64 }, (_, index) => ({
          menu_id: BigInt(1000 - index),
          parent_id: BigInt(999 - index),
          menu_type: 1,
          status: 1,
          depth: index + 1,
          is_cycle: false,
        })),
      );
      await expect(
        service.update(BigInt(2), { parentId: "999" }, adminUser),
      ).rejects.toThrow("菜单层级超过上限");
    });

    it("祖先链在上限以内时应允许移动", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      // 63 行祖先 + 自身 = 64 层，恰好等于上限
      mockPrisma.$queryRaw.mockResolvedValue(
        Array.from({ length: 63 }, (_, index) => ({
          menu_id: BigInt(1000 - index),
          parent_id: BigInt(999 - index),
          menu_type: 1,
          status: 1,
          depth: index + 1,
          is_cycle: false,
        })),
      );
      mockPrisma.sysMenu.update.mockResolvedValue({});
      await service.update(BigInt(2), { parentId: "999" }, adminUser);
      expect(mockPrisma.sysMenu.update).toHaveBeenCalled();
    });

    it("祖先链存在脏数据环时应拒绝", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      mockPrisma.$queryRaw.mockResolvedValue([
        { menu_id: 999n, parent_id: 998n, menu_type: 1, status: 1, depth: 1, is_cycle: false },
        { menu_id: 998n, parent_id: 999n, menu_type: 1, status: 1, depth: 2, is_cycle: true },
      ]);
      await expect(
        service.update(BigInt(2), { parentId: "999" }, adminUser),
      ).rejects.toThrow("菜单层级存在循环引用");
    });

    it("合法移动只查一次祖先链", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(2) });
      mockPrisma.$queryRaw.mockResolvedValue([
        { menu_id: 999n, parent_id: 1n, menu_type: 1, status: 1, depth: 1, is_cycle: false },
        { menu_id: 1n, parent_id: 0n, menu_type: 0, status: 1, depth: 2, is_cycle: false },
      ]);
      mockPrisma.sysMenu.update.mockResolvedValue({});
      await service.update(BigInt(2), { parentId: "999" }, adminUser);
      const ancestorQueries = mockPrisma.$queryRaw.mock.calls.filter(([sql]) =>
        sqlText(sql).includes("WITH RECURSIVE ancestors"),
      );
      expect(ancestorQueries).toHaveLength(1);
      expect(mockPrisma.sysMenu.findUnique).toHaveBeenCalledTimes(1);
      expect(mockPrisma.sysMenu.update).toHaveBeenCalled();
    });

    it("移动菜单应在同一树锁事务内校验并写入", async () => {
      const existing = {
        menuId: BigInt(2),
        menuType: 0,
        status: 1,
      };
      mockPrisma.sysMenu.findUnique.mockResolvedValue(existing);
      mockPrisma.sysMenu.update.mockResolvedValue({});
      // 模拟加锁前的旧快照：目标父节点当时已停用；拿锁后的最新状态是启用。
      mockPrisma.$queryRaw.mockResolvedValue([
        {
          menu_id: 10n,
          parent_id: 0n,
          menu_type: 1,
          status: 0,
          depth: 1,
          is_cycle: false,
        },
      ]);
      const events: string[] = [];
      const txQueryRaw = vi.fn(async (sql: unknown) => {
        const text = sqlText(sql);
        if (text.includes("pg_advisory_xact_lock")) events.push("lock");
        if (!text.includes("WITH RECURSIVE ancestors")) return [];
        events.push("parent");
        return [
          {
            menu_id: 10n,
            parent_id: 0n,
            menu_type: 1,
            status: 1,
            depth: 1,
            is_cycle: false,
          },
        ];
      });
      const txUpdate = vi.fn(async () => {
        events.push("write");
        return { menuId: BigInt(2) };
      });
      const tx = {
        $queryRaw: txQueryRaw,
        sysMenu: {
          findUnique: vi.fn().mockResolvedValue(existing),
          count: vi.fn().mockResolvedValue(0),
          update: txUpdate,
        },
      };
      mockPrisma.$transaction.mockImplementationOnce(async (fn: any) =>
        fn(tx),
      );

      await service.update(BigInt(2), { parentId: "10" }, adminUser);

      expect(events).toEqual(["lock", "parent", "write"]);
      expect(mockPrisma.$queryRaw).not.toHaveBeenCalled();
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
      expect(txUpdate).toHaveBeenCalledWith({
        where: { menuId: BigInt(2) },
        data: { parentId: BigInt(10) },
      });
    });

    it("停用父节点的更新也应持有菜单树锁", async () => {
      const existing = { menuId: BigInt(1), menuType: 0, status: 1 };
      mockPrisma.sysMenu.findUnique.mockResolvedValue(existing);
      mockPrisma.sysMenu.update.mockResolvedValue({});
      const events: string[] = [];
      const txQueryRaw = vi.fn(async (sql: unknown) => {
        if (sqlText(sql).includes("pg_advisory_xact_lock")) events.push("lock");
        return [];
      });
      const txUpdate = vi.fn(async () => {
        events.push("write");
        return { ...existing, status: 0 };
      });
      const tx = {
        $queryRaw: txQueryRaw,
        sysMenu: {
          findUnique: vi.fn().mockResolvedValue(existing),
          update: txUpdate,
        },
      };
      mockPrisma.$transaction.mockImplementationOnce(async (fn: any) =>
        fn(tx),
      );

      await service.update(BigInt(1), { status: 0 }, adminUser);

      expect(events).toEqual(["lock", "write"]);
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
      expect(txUpdate).toHaveBeenCalledWith({
        where: { menuId: BigInt(1) },
        data: { status: 0 },
      });
    });

    it("应正确更新菜单字段", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.update.mockResolvedValue({});
      await service.update(
        BigInt(1),
        { menuName: "New Name", status: 0 },
        adminUser,
      );
      expect(mockPrisma.sysMenu.update).toHaveBeenCalledWith({
        where: { menuId: BigInt(1) },
        data: { menuName: "New Name", status: 0 },
      });
      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "menu",
        id: BigInt(1),
        fields: ["permissions"],
      });
    });

    it("更新权限标识重复时应映射为 ConflictException", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.update.mockRejectedValue(
        Object.assign(new Error("Unique constraint"), { code: "P2002" }),
      );

      await expect(
        service.update(BigInt(2), { permission: "system:user:add" }, adminUser),
      ).rejects.toThrow("权限标识已存在");
    });

    it("修改权限标识时应清除用户权限缓存", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.update(
        BigInt(1),
        { permission: "system:user:add" },
        adminUser,
      );

      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "menu",
        id: BigInt(1),
        fields: ["permissions"],
      });
    });

    it("仅修改名称时不应清除用户权限缓存", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.update(BigInt(1), { menuName: "New Name" }, adminUser);

      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "menu",
        id: BigInt(1),
        fields: ["tree"],
      });
    });

    it("非超管修改权限标识应被拒绝", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(2),
        permission: "system:menu:list",
        status: 1,
        menuType: 1,
        path: "/system/menus",
      });

      await expect(
        service.update(
          BigInt(1),
          { permission: "system:role:grant" },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
    });

    it("非超管不能修改状态、类型或路由路径", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(2),
        permission: "system:menu:list",
        status: 1,
        menuType: 1,
        path: "/system/menus",
      });

      await expect(
        service.update(BigInt(1), { status: 0 }, normalUser),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.update(BigInt(1), { menuType: 2 }, normalUser),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.update(BigInt(1), { path: "/evil" }, normalUser),
      ).rejects.toThrow(ForbiddenException);
    });

    it("非超管不能修改菜单元信息", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(2),
        permission: null,
        status: 1,
        menuType: 1,
        path: "/system/menus",
        metaInfo: '{"icon":"old"}',
      });

      await expect(
        service.update(
          BigInt(1),
          { metaInfo: '{"icon":"shield"}' },
          normalUser,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
    });

    it("非超管可以维护名称等展示字段", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(2),
        permission: "system:menu:list",
        status: 1,
        menuType: 1,
        path: "/system/menus",
      });
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.update(BigInt(1), { menuName: "新名称" }, normalUser);

      expect(mockPrisma.sysMenu.update).toHaveBeenCalled();
    });

    it("非超管不能修改他人创建的菜单", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(3),
        permission: null,
        status: 1,
        menuType: 1,
        path: "/system/menus",
      });

      await expect(
        service.update(BigInt(1), { menuName: "新名称" }, normalUser),
      ).rejects.toThrow(ForbiddenException);
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
    });

    it("超管可以修改任意菜单", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(3),
        permission: null,
        status: 1,
        menuType: 1,
        path: "/system/menus",
      });
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.update(BigInt(1), { menuName: "新名称" }, adminUser);

      expect(mockPrisma.sysMenu.update).toHaveBeenCalled();
    });

    it("parentId 为 null 时应返回 400 而不是 500", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        permission: null,
        status: 1,
        menuType: 0,
        path: null,
      });

      await expect(
        service.update(BigInt(1), { parentId: null as never }, adminUser),
      ).rejects.toThrow(BadRequestException);
    });

    it("有子菜单的节点不能改为按钮类型", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        menuType: 0,
      });
      mockPrisma.sysMenu.count.mockResolvedValue(2);

      await expect(
        service.update(BigInt(1), { menuType: 2 }, adminUser),
      ).rejects.toThrow("存在子菜单，不能改为按钮类型");
      expect(mockPrisma.$transaction).toHaveBeenCalled();
      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
    });

    it("无子菜单的节点可以改为按钮类型", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        menuType: 1,
      });
      mockPrisma.sysMenu.count.mockResolvedValue(0);
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.update(BigInt(1), { menuType: 2 }, adminUser);

      expect(mockPrisma.sysMenu.update).toHaveBeenCalledWith({
        where: { menuId: BigInt(1) },
        data: { menuType: 2 },
      });
    });

    it("按钮类型节点修改其他字段时不查询子菜单计数", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        menuType: 2,
      });
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.update(BigInt(1), { menuType: 2, menuName: "改名" }, adminUser);

      expect(mockPrisma.sysMenu.count).not.toHaveBeenCalled();
      expect(mockPrisma.sysMenu.update).toHaveBeenCalled();
    });
  });

  describe("remove", () => {
    beforeEach(() => {
      // 事务内依次执行 set_config、advisory lock 与菜单行 FOR UPDATE；
      // 默认菜单行存在，具体用例可覆盖为 [] 模拟并发软删。
      mockPrisma.$queryRaw.mockImplementation(async (sql: unknown) =>
        sqlText(sql).includes("FROM sys_menu")
          ? [{ menu_id: BigInt(1) }]
          : [],
      );
    });

    it("菜单不存在时应抛出 NotFoundException", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue(null);
      await expect(service.remove(BigInt(999), adminUser)).rejects.toThrow(
        NotFoundException,
      );
    });

    it("有子菜单时应拒绝删除", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.count.mockResolvedValue(2);
      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow("有 2 个子菜单");
    });

    it("有角色关联时应拒绝删除", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.count.mockResolvedValue(0);
      mockPrisma.sysRoleMenu.count.mockResolvedValue(3);
      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "有 3 个角色关联此菜单",
      );
    });

    it("无子菜单且无角色关联时应逻辑删除", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.count.mockResolvedValue(0);
      mockPrisma.sysRoleMenu.count.mockResolvedValue(0);
      mockPrisma.sysMenu.update.mockResolvedValue({});
      await service.remove(BigInt(1), adminUser);
      // 计数与删除必须在同一事务、同一 advisory lock 临界区内
      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(mockPrisma.$transaction).toHaveBeenCalled();
      // 必须在 advisory lock 之后、角色关联计数之前锁定菜单行，
      // 与 assignMenus 的 FOR SHARE 串行化
      const rawCalls = mockPrisma.$queryRaw.mock.calls;
      const advisoryIndex = rawCalls.findIndex(([sql]) =>
        sqlText(sql).includes("pg_advisory_xact_lock"),
      );
      const menuLockIndex = rawCalls.findIndex(([sql]) => {
        const text = sqlText(sql);
        return text.includes("FROM sys_menu") && text.includes("FOR UPDATE");
      });
      expect(advisoryIndex).toBeGreaterThanOrEqual(0);
      expect(menuLockIndex).toBeGreaterThan(advisoryIndex);
      const menuLockText = sqlText(rawCalls[menuLockIndex]?.[0]);
      expect(menuLockText).toContain("deleted_at IS NULL");
      const menuLockOrder =
        mockPrisma.$queryRaw.mock.invocationCallOrder[menuLockIndex];
      const roleMenuCountOrder =
        mockPrisma.sysRoleMenu.count.mock.invocationCallOrder[0];
      if (menuLockOrder === undefined || roleMenuCountOrder === undefined) {
        throw new Error("缺少菜单行锁或角色关联计数的调用顺序");
      }
      expect(menuLockOrder).toBeLessThan(roleMenuCountOrder);
      expect(mockPrisma.sysMenu.update).toHaveBeenCalledWith({
        where: { menuId: BigInt(1) },
        data: { deletedAt: expect.any(Date) },
      });
      expect(mockCache.invalidateFor).toHaveBeenCalledWith({
        entity: "menu",
        id: BigInt(1),
        fields: ["tree"],
      });
    });

    it("持锁时发现菜单已被并发软删应抛出 NotFoundException", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.$queryRaw.mockResolvedValue([]);

      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        NotFoundException,
      );
      expect(mockPrisma.sysMenu.count).not.toHaveBeenCalled();
      expect(mockPrisma.sysRoleMenu.count).not.toHaveBeenCalled();
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
      expect(mockCache.invalidateFor).not.toHaveBeenCalled();
    });

    it("并发删除（P2025）应映射为 NotFoundException 而不是 500", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.count.mockResolvedValue(0);
      mockPrisma.sysRoleMenu.count.mockResolvedValue(0);
      mockPrisma.sysMenu.update.mockRejectedValue(
        Object.assign(new Error("Record to update not found"), {
          code: "P2025",
        }),
      );

      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow("菜单不存在");
    });

    it("数据库触发器拒绝时应映射为 BadRequestException", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({ menuId: BigInt(1) });
      mockPrisma.sysMenu.count.mockResolvedValue(0);
      mockPrisma.sysRoleMenu.count.mockResolvedValue(0);
      mockPrisma.sysMenu.update.mockRejectedValue(
        Object.assign(
          new Error(
            "Raw query failed. Code: `23514`. Message: `存在子菜单，不能删除`",
          ),
          { name: "PrismaClientUnknownRequestError" },
        ),
      );

      await expect(service.remove(BigInt(1), adminUser)).rejects.toThrow(
        "数据完整性约束校验失败",
      );
    });

    it("非超管不能删除他人创建的菜单", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(1),
        permission: null,
      });

      await expect(service.remove(BigInt(1), normalUser)).rejects.toThrow(
        "仅超级管理员可删除该菜单",
      );
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
    });

    it("非超管不能删除带权限标识的菜单", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(2),
        permission: "system:user:add",
      });

      await expect(service.remove(BigInt(1), normalUser)).rejects.toThrow(
        "仅超级管理员可删除该菜单",
      );
      expect(mockPrisma.sysMenu.update).not.toHaveBeenCalled();
    });

    it("非超管可以删除自己创建且无权限标识的菜单", async () => {
      mockPrisma.sysMenu.findUnique.mockResolvedValue({
        menuId: BigInt(1),
        creatorId: BigInt(2),
        permission: null,
      });
      mockPrisma.sysMenu.count.mockResolvedValue(0);
      mockPrisma.sysRoleMenu.count.mockResolvedValue(0);
      mockPrisma.sysMenu.update.mockResolvedValue({});

      await service.remove(BigInt(1), normalUser);

      expect(mockPrisma.sysMenu.update).toHaveBeenCalledWith({
        where: { menuId: BigInt(1) },
        data: { deletedAt: expect.any(Date) },
      });
    });
  });
});

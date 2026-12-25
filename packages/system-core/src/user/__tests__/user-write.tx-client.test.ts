/**
 * @file 用户写事务连接池自锁回归测试
 *
 * 交互式事务内若通过根 Prisma 客户端复查角色层级，每个事务都会向连接池
 * 再借一条连接；当并发事务数达到 DB_CONNECTION_LIMIT 时会互相等待连接超时
 * （P2024/P2028）。本测试在事务开启期间让根客户端的关联查询直接抛出池耗尽
 * 错误，验证事务内复查一律复用事务客户端 tx。
 */

import type { CurrentUser } from "@uniplate/server-core";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { UserAuthzService } from "../user-authz.service";
import { UserWriteService } from "../user-write.service";
import { resolveAndApplyDataScope } from "../../rbac/data-scope-resolver";

vi.mock("../../rbac/data-scope-resolver", () => ({
  resolveAndApplyDataScope: vi.fn(),
}));

const operator: CurrentUser = {
  id: "42",
  username: "manager",
  nickname: "Manager",
  userType: "admin",
  isAdmin: false,
  roleIds: ["2"],
  deptId: "10",
  status: 1,
};

const target = {
  userId: BigInt(2),
  username: "target",
  nickname: "Target",
  email: null,
  phoneNumber: null,
  avatar: null,
  status: 1,
  isAdmin: false,
  deptId: BigInt(10),
  dept: null,
  loginIp: null,
  loginDate: null,
  createTime: new Date(),
  updateTime: new Date(),
};

/** 模拟连接池被占满时根客户端再次借连接的失败 */
const POOL_EXHAUSTED = "P2024: Connection pool timeout";

describe("用户写事务内的角色层级复查", () => {
  let inTransaction: boolean;
  let rootPrisma: any;
  let tx: any;
  let rbacCache: any;
  let userRoleService: any;
  let passwordHasher: any;
  let write: UserWriteService;

  beforeEach(() => {
    vi.clearAllMocks();
    inTransaction = false;
    vi.mocked(resolveAndApplyDataScope).mockResolvedValue(undefined);

    const rootRoleQuery = vi.fn(async () => {
      if (inTransaction) throw new Error(POOL_EXHAUSTED);
      return [{ roleId: BigInt(2) }];
    });

    rootPrisma = {
      sysUser: {
        findFirst: vi.fn().mockResolvedValue(target),
        findMany: vi
          .fn()
          .mockResolvedValue([{ userId: target.userId, isAdmin: false }]),
        updateMany: vi.fn(),
      },
      sysUserRole: { findMany: rootRoleQuery },
      $transaction: vi.fn(async (fn: any) => {
        inTransaction = true;
        try {
          return await fn(tx);
        } finally {
          inTransaction = false;
        }
      }),
    };

    tx = {
      sysUser: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        findFirst: vi.fn().mockResolvedValue(target),
      },
      sysUserRole: {
        findMany: vi.fn().mockResolvedValue([{ roleId: BigInt(2) }]),
      },
    };

    rbacCache = { invalidateFor: vi.fn().mockResolvedValue(undefined) };
    userRoleService = {
      assignRoles: vi.fn().mockResolvedValue(undefined),
      removeByUserIds: vi.fn().mockResolvedValue(1),
    };
    passwordHasher = { hash: vi.fn().mockResolvedValue("hashed") };

    const authz = new UserAuthzService(rootPrisma, {} as any);
    write = new UserWriteService(
      rootPrisma,
      rbacCache,
      userRoleService,
      authz,
      passwordHasher,
    );
  });

  it("update 事务内的角色层级复查应复用 tx", async () => {
    await expect(
      write.update(target.userId, { nickname: "New" }, operator),
    ).resolves.toMatchObject({ userId: target.userId });
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(2);
  });

  it("resetPassword 事务内的角色层级复查应复用 tx", async () => {
    await expect(
      write.resetPassword(
        target.userId,
        { password: "new-password" },
        operator,
      ),
    ).resolves.toEqual({ success: true });
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(2);
  });

  it("remove 事务内的角色层级复查应复用 tx", async () => {
    await expect(write.remove(target.userId, operator)).resolves.toEqual({
      success: true,
    });
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(2);
  });

  it("batchRemove 事务内的角色层级复查应复用 tx", async () => {
    await expect(
      write.batchRemove({ ids: [String(target.userId)] }, operator),
    ).resolves.toEqual({ count: 1 });
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(2);
  });

  it("batchUpdateStatus 事务内的角色层级复查应复用 tx", async () => {
    await expect(
      write.batchUpdateStatus(
        { ids: [String(target.userId)], status: 0 },
        operator,
      ),
    ).resolves.toEqual({ count: 1 });
    expect(tx.sysUserRole.findMany).toHaveBeenCalledTimes(2);
  });
});

/**
 * @file 角色自定义部门（数据权限）停用校验测试
 *
 * 回归（第五轮 P3-17）：`replaceRoleDepts` 只校验部门存在性，不校验
 * `status=1`，API 层可以把已停用部门写进角色的自定义数据权限。
 *
 * 与用户角色同理：`getRoleDepts` 会回显含停用的部门（否则编辑表单保存时
 * 会静默丢掉原有授权），因此规则是「停用部门只允许保留已有授权，不允许新增」。
 */
import { describe, expect, it, vi } from "vitest";

import { SysRoleService } from "../sys-role.service";
import { RoleAuthzService } from "../role-authz.service";
import { RoleGrantService } from "../role-grant.service";

/** 超管操作者 */
const adminUser = {
  id: "1",
  username: "admin",
  nickname: "Admin",
  userType: "admin" as const,
  isAdmin: true,
  roleIds: ["1"],
  deptId: "1",
  status: 1,
};

/** 部门状态表：id -> status（未列出即不存在） */
type DeptTable = Record<string, number>;

/** 构造角色服务的 Prisma mock */
function createPrisma(options: {
  depts: DeptTable;
  existingDeptIds?: string[];
}) {
  const deptRows = Object.entries(options.depts).map(([id, status]) => ({
    deptId: BigInt(id),
    status,
  }));
  const existingDeptIds = options.existingDeptIds ?? [];

  const prisma = {
    sysRole: {
      findUnique: vi.fn().mockResolvedValue({ roleId: BigInt(1), dataScope: 2 }),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    sysUserRole: { findMany: vi.fn().mockResolvedValue([]) },
    sysRoleDept: {
      findMany: vi.fn(async () =>
        existingDeptIds.map((deptId) => ({ deptId: BigInt(deptId) })),
      ),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
    sysDept: {
      findMany: vi.fn(async ({ where }: any) => {
        const wanted = new Set(
          (where?.deptId?.in ?? []).map((id: bigint) => String(id)),
        );
        return deptRows.filter((row) => wanted.has(String(row.deptId)));
      }),
    },
    // 事务内的行锁：角色行始终存在，部门行返回本文件构造的部门表
    $queryRaw: vi.fn(async (sql: any) => {
      const text = sql.strings.join(" ");
      if (text.includes("FROM sys_role")) return [{ role_id: BigInt(1) }];
      return deptRows.map((row) => ({ dept_id: row.deptId }));
    }),
    $transaction: vi.fn(),
  } as any;
  prisma.$transaction.mockImplementation(async (fn: any) => fn(prisma));
  return prisma;
}

/** 构造角色服务 */
function createService(prisma: any) {
  const cache = {
    invalidateFor: vi.fn(),
    clearUserPermissionCache: vi.fn(),
    clearUserPermissionCaches: vi.fn(),
    clearAllPermissionCache: vi.fn(),
  };
  const roleAuthz = new RoleAuthzService(prisma, cache as any);
  const roleGrant = new RoleGrantService(prisma, cache as any, roleAuthz);
  return new SysRoleService(prisma, cache as any, roleGrant, roleAuthz);
}

describe("SysRoleService.assignDepts 停用部门校验", () => {
  it("全部为启用部门时应通过", async () => {
    const prisma = createPrisma({ depts: { "2": 1, "3": 1 } });
    const service = createService(prisma);

    await service.assignDepts(BigInt(1), ["2", "3"], adminUser);

    expect(prisma.sysRoleDept.createMany).toHaveBeenCalledWith({
      data: [
        { roleId: BigInt(1), deptId: BigInt(2) },
        { roleId: BigInt(1), deptId: BigInt(3) },
      ],
    });
  });

  it("新增已停用部门应被拒绝", async () => {
    const prisma = createPrisma({ depts: { "2": 1, "3": 0 } });
    const service = createService(prisma);

    await expect(
      service.assignDepts(BigInt(1), ["2", "3"], adminUser),
    ).rejects.toThrow("部分部门不存在或已停用");
    expect(prisma.sysRoleDept.createMany).not.toHaveBeenCalled();
  });

  it("保留角色原有的停用部门授权应通过", async () => {
    const prisma = createPrisma({
      depts: { "2": 1, "3": 0 },
      existingDeptIds: ["3"],
    });
    const service = createService(prisma);

    await expect(
      service.assignDepts(BigInt(1), ["2", "3"], adminUser),
    ).resolves.toEqual({ success: true });
  });

  it("完全不存在的部门应被拒绝", async () => {
    const prisma = createPrisma({ depts: {} });
    const service = createService(prisma);

    await expect(
      service.assignDepts(BigInt(1), ["999"], adminUser),
    ).rejects.toThrow("部分部门不存在或已停用");
  });
});

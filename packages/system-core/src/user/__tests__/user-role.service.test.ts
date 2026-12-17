/**
 * @file 用户角色关联服务单元测试
 */

import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { UserRoleService } from "../user-role.service";

/** 构造事务客户端；roles 为「角色 ID → 状态」 */
function createTx(roles: Record<string, number> = { "1": 1 }) {
  const rows = Object.entries(roles).map(([id, status]) => ({
    roleId: BigInt(id),
    status,
  }));
  return {
    $queryRaw: vi.fn().mockResolvedValue([]),
    sysRole: {
      findMany: vi.fn(async ({ where }: any) => {
        const wanted = new Set(
          (where?.roleId?.in ?? []).map((id: bigint) => String(id)),
        );
        return rows.filter((row) => wanted.has(String(row.roleId)));
      }),
    },
    sysUserRole: {
      findMany: vi.fn().mockResolvedValue([]),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
  } as any;
}

describe("UserRoleService.assignRoles", () => {
  it("应先去重再校验和写入，避免重复 ID 误报数量不匹配", async () => {
    const tx = createTx();
    const service = new UserRoleService();

    await service.assignRoles(tx, BigInt(1), ["1", "01", "1"]);

    expect(tx.sysRole.findMany).toHaveBeenCalledWith({
      where: { roleId: { in: [BigInt(1)] } },
      select: { roleId: true, status: true },
    });
    expect(tx.sysUserRole.createMany).toHaveBeenCalledWith({
      data: [{ userId: BigInt(1), roleId: BigInt(1) }],
    });
  });

  it("空角色列表应只清除旧关联", async () => {
    const tx = createTx();
    const service = new UserRoleService();

    await service.assignRoles(tx, BigInt(1), []);

    expect(tx.sysUserRole.deleteMany).toHaveBeenCalledWith({
      where: { userId: BigInt(1) },
    });
    expect(tx.sysRole.findMany).not.toHaveBeenCalled();
    expect(tx.sysUserRole.createMany).not.toHaveBeenCalled();
  });

  it("角色列表为 null 时应返回 400，而不是抛 TypeError", async () => {
    const tx = createTx();
    const service = new UserRoleService();

    await expect(
      service.assignRoles(tx, BigInt(1), null as unknown as string[]),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.sysUserRole.deleteMany).not.toHaveBeenCalled();
    expect(tx.sysRole.findMany).not.toHaveBeenCalled();
  });
});

describe("UserRoleService.removeByUserIds", () => {
  it("应去重后批量删除用户角色关联", async () => {
    const tx = createTx();
    tx.sysUserRole.deleteMany.mockResolvedValue({ count: 2 });
    const service = new UserRoleService();

    const count = await service.removeByUserIds(tx, [
      BigInt(2),
      BigInt(2),
      BigInt(3),
    ]);

    expect(tx.sysUserRole.deleteMany).toHaveBeenCalledWith({
      where: { userId: { in: [BigInt(2), BigInt(3)] } },
    });
    expect(count).toBe(2);
  });

  it("空列表不应访问数据库", async () => {
    const tx = createTx();
    const service = new UserRoleService();

    await expect(service.removeByUserIds(tx, [])).resolves.toBe(0);
    expect(tx.sysUserRole.deleteMany).not.toHaveBeenCalled();
  });
});

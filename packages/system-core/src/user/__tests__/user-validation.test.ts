/**
 * @file 停用角色关联校验测试
 *
 * 回归（第五轮 P3-17）：`validateRoleIds` 只校验存在性，不校验 `status=1`，
 * API 层可以把已停用角色分配给用户。
 *
 * 但直接要求 `status=1` 会与既有设计冲突：用户详情会回显**含停用**的角色
 * （否则编辑表单保存时会静默丢掉原有停用关联）。因此规则是：
 * 「停用角色仅允许保留已有关系，不允许新增」。
 */
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import { UserRoleService } from "../user-role.service";
import { validateRoleIds } from "../user-validation";

/** 角色状态表：id -> status（未列出即不存在） */
type RoleTable = Record<string, number>;

/** 构造角色校验用的事务客户端 */
function createTx(options: {
  roles: RoleTable;
  existingRoleIds?: string[];
}) {
  const roleRows = Object.entries(options.roles).map(([id, status]) => ({
    roleId: BigInt(id),
    status,
  }));
  const existingRoleIds = options.existingRoleIds ?? [];

  return {
    $queryRaw: vi.fn().mockResolvedValue([]),
    sysRole: {
      // 模拟软删除扩展：只返回传入 ID 中真实存在的行
      findMany: vi.fn(async ({ where }: any) => {
        const wanted = new Set(
          (where?.roleId?.in ?? []).map((id: bigint) => String(id)),
        );
        return roleRows.filter((row) => wanted.has(String(row.roleId)));
      }),
    },
    sysUserRole: {
      findMany: vi.fn(async () =>
        existingRoleIds.map((roleId) => ({ roleId: BigInt(roleId) })),
      ),
      deleteMany: vi.fn(),
      createMany: vi.fn(),
    },
  } as any;
}

describe("validateRoleIds 停用角色校验", () => {
  it("全部为启用角色时应通过", async () => {
    const tx = createTx({ roles: { "1": 1, "2": 1 } });
    await expect(validateRoleIds(tx, ["1", "2"], BigInt(9))).resolves.toBe(
      undefined,
    );
  });

  it("新增已停用角色应被拒绝", async () => {
    // 角色 3 存在但停用，且用户原本没有该关联
    const tx = createTx({ roles: { "1": 1, "3": 0 }, existingRoleIds: [] });
    await expect(validateRoleIds(tx, ["1", "3"], BigInt(9))).rejects.toThrow(
      "部分角色不存在或已停用",
    );
  });

  it("保留用户原有的停用角色关联应通过", async () => {
    // 角色 3 停用，但用户本来就关联着它：编辑其他字段不能因此 400
    const tx = createTx({ roles: { "1": 1, "3": 0 }, existingRoleIds: ["3"] });
    await expect(validateRoleIds(tx, ["1", "3"], BigInt(9))).resolves.toBe(
      undefined,
    );
  });

  it("完全不存在的角色应被拒绝", async () => {
    const tx = createTx({ roles: {}, existingRoleIds: [] });
    await expect(validateRoleIds(tx, ["999"], BigInt(9))).rejects.toThrow(
      "部分角色不存在或已停用",
    );
  });

  it("创建用户（userId=null）时停用角色一律被拒绝", async () => {
    const tx = createTx({ roles: { "3": 0 }, existingRoleIds: ["3"] });
    await expect(validateRoleIds(tx, ["3"], null)).rejects.toThrow(
      "部分角色不存在或已停用",
    );
  });
});

describe("UserRoleService.assignRoles 停用角色校验", () => {
  it("应先锁定角色行再写关联表（与角色删除串行化）", async () => {
    const order: string[] = [];
    const tx = createTx({ roles: { "1": 1 } });
    tx.$queryRaw.mockImplementation(async () => {
      order.push("lock");
      return [];
    });
    tx.sysUserRole.deleteMany.mockImplementation(async () => {
      order.push("write");
      return { count: 0 };
    });
    const service = new UserRoleService();

    await service.assignRoles(tx, BigInt(9), ["1"]);

    expect(order).toEqual(["lock", "write"]);
  });

  it("应把用户当前关联传给校验，允许保留原有停用角色", async () => {
    const tx = createTx({ roles: { "1": 1, "3": 0 }, existingRoleIds: ["3"] });
    const service = new UserRoleService();

    await service.assignRoles(tx, BigInt(9), ["1", "3"]);

    expect(tx.sysUserRole.createMany).toHaveBeenCalledWith({
      data: [
        { userId: BigInt(9), roleId: BigInt(1) },
        { userId: BigInt(9), roleId: BigInt(3) },
      ],
    });
  });

  it("新增停用角色时应拒绝且不删除旧关联", async () => {
    const tx = createTx({ roles: { "3": 0 }, existingRoleIds: [] });
    const service = new UserRoleService();

    await expect(
      service.assignRoles(tx, BigInt(9), ["3"]),
    ).rejects.toBeInstanceOf(BadRequestException);
    // 校验必须在删除之前完成，否则失败路径依赖事务回滚恢复旧关联
    expect(tx.sysUserRole.deleteMany).not.toHaveBeenCalled();
  });
});

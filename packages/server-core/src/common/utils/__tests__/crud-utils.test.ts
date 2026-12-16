/**
 * @file CRUD 工具函数单元测试
 */
import { describe, expect, it, vi } from "vitest";
import { findOrThrow, restoreSoftDeleted } from "../crud-utils";

describe("findOrThrow", () => {
  it("传入 select 时应只查询投影字段", async () => {
    const findUnique = vi.fn().mockResolvedValue({ userId: BigInt(1) });

    await findOrThrow(findUnique as any, { userId: BigInt(1) }, "用户", {
      userId: true,
    });

    expect(findUnique).toHaveBeenCalledWith({
      where: { userId: BigInt(1) },
      select: { userId: true },
    });
  });

  it("不传 select 时应保持原有 where 查询", async () => {
    const findUnique = vi.fn().mockResolvedValue({ userId: BigInt(1) });

    await findOrThrow(findUnique as any, { userId: BigInt(1) }, "用户");

    expect(findUnique).toHaveBeenCalledWith({
      where: { userId: BigInt(1) },
    });
  });

  it("实体不存在时应抛出 NotFoundException", async () => {
    await expect(
      findOrThrow(
        vi.fn().mockResolvedValue(null) as any,
        { userId: BigInt(1) },
        "用户",
      ),
    ).rejects.toThrow("不存在");
  });
});

describe("restoreSoftDeleted", () => {
  it("应以 deletedAt not null 为条件清空删除时间", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });

    const restored = await restoreSoftDeleted(updateMany as any, {
      userId: BigInt(1),
    });

    expect(restored).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { userId: BigInt(1), deletedAt: { not: null } },
      data: { deletedAt: null },
    });
  });

  it("记录未删除时应返回 0", async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    await expect(
      restoreSoftDeleted(updateMany as any, { userId: BigInt(2) }),
    ).resolves.toBe(0);
  });
});

/**
 * @file CRUD 工具函数单元测试
 */
import { describe, expect, it, vi } from "vitest";
import { restoreSoftDeleted } from "../crud-utils";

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

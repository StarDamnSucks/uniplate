import { CACHE_TTL } from "@uniplate/server-core";

import { PrismaOperationLogWriter } from "../operation-log-writer.service";

describe("PrismaOperationLogWriter", () => {
  const create = vi.fn().mockResolvedValue({});
  const findUnique = vi
    .fn()
    .mockResolvedValue({ deptName: "研发部门" });
  const prisma = {
    sysOperationLog: { create },
    sysDept: { findUnique },
  };
  const cache = {
    getOrSetVersioned: vi.fn(
      (
        _key: string,
        _versionKey: string,
        factory: () => Promise<unknown>,
        _ttl: number,
      ) =>
        factory(),
    ),
  };
  const writer = new PrismaOperationLogWriter(
    prisma as never,
    cache as never,
  );

  beforeEach(() => {
    vi.clearAllMocks();
    cache.getOrSetVersioned.mockImplementation(
      (
        _key: string,
        _versionKey: string,
        factory: () => Promise<unknown>,
      ) => factory(),
    );
  });

  it("write 委托 Prisma 写入", async () => {
    const data = { username: "admin" } as never;
    await writer.write(data);
    expect(create).toHaveBeenCalledWith({ data });
  });

  it("getDeptName 使用部门名缓存 key 与 300s TTL", async () => {
    await expect(writer.getDeptName("10")).resolves.toBe("研发部门");
    expect(cache.getOrSetVersioned).toHaveBeenCalledWith(
      "cache:dept:name:10",
      "cache:depts:ver",
      expect.any(Function),
      CACHE_TTL.DEPT_NAME,
    );
    expect(findUnique).toHaveBeenCalledWith({
      where: { deptId: BigInt(10) },
      select: { deptName: true },
    });
  });

  it("查询失败时返回空串", async () => {
    cache.getOrSetVersioned.mockRejectedValueOnce(new Error("redis down"));
    await expect(writer.getDeptName("10")).resolves.toBe("");
  });
});

describe("PrismaOperationLogWriter 边界", () => {
  it("部门不存在时返回空串", async () => {
    const cache = {
      getOrSetVersioned: (
        _key: string,
        _versionKey: string,
        factory: () => Promise<unknown>,
      ) => factory(),
    };
    const prisma = {
      sysDept: { findUnique: vi.fn().mockResolvedValue(null) },
      sysOperationLog: { create: vi.fn() },
    };
    const w = new PrismaOperationLogWriter(prisma as never, cache as never);
    await expect(w.getDeptName("99")).resolves.toBe("");
  });
});

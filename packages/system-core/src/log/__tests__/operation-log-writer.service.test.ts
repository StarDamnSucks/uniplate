import { CACHE_TTL } from "@uniplate/server-core";

import { PrismaOperationLogWriter } from "../operation-log-writer.service";

describe("PrismaOperationLogWriter", () => {
  const create = vi.fn().mockResolvedValue({});
  const deadLetterCreate = vi.fn().mockResolvedValue({});
  const findUnique = vi
    .fn()
    .mockResolvedValue({ deptName: "研发部门" });
  const prisma = {
    sysOperationLog: { create },
    sysOperationLogDeadLetter: { create: deadLetterCreate },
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

  it("writeDeadLetter 把 BigInt 转字符串后存入 JSON 字段", async () => {
    const data = {
      userId: 1n,
      deptId: 10n,
      username: "admin",
      operationTime: new Date("2026-01-01T00:00:00Z"),
    } as never;

    await writer.writeDeadLetter(data, "db down", 3);

    expect(deadLetterCreate).toHaveBeenCalledWith({
      data: {
        payload: {
          userId: "1",
          deptId: "10",
          username: "admin",
          operationTime: "2026-01-01T00:00:00.000Z",
        },
        error: "db down",
        attempts: 3,
      },
    });
  });

  it("writeDeadLetter 截断超长错误信息", async () => {
    await writer.writeDeadLetter({} as never, "x".repeat(5_000), 3);

    const stored = deadLetterCreate.mock.calls[0][0].data.error as string;
    expect(stored).toHaveLength(4_000);
  });

  it("writeDeadLetter 写入失败时向上抛出，供调用方计为丢失", async () => {
    deadLetterCreate.mockRejectedValueOnce(new Error("still down"));

    await expect(
      writer.writeDeadLetter({} as never, "db down", 3),
    ).rejects.toThrow("still down");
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

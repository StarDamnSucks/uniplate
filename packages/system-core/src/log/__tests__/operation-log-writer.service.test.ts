import { CACHE_TTL, type OperationLogPayload } from "@uniplate/server-core";

import { PrismaOperationLogWriter } from "../operation-log-writer.service";

/** 构造完整操作日志 payload */
function makePayload(
  overrides: Partial<OperationLogPayload> = {},
): OperationLogPayload {
  return {
    businessType: 1,
    requestMethod: 1,
    requestModule: "user",
    requestUrl: "/sys-users",
    calledMethod: "SysUserController.create",
    operatorType: 1,
    userId: 1n,
    username: "admin",
    operatorIp: "127.0.0.1",
    operatorLocation: "内网",
    deptId: 10n,
    deptName: "研发部门",
    operationParam: "{}",
    operationResult: "{}",
    status: 1,
    errorStack: "",
    costTime: 12,
    operationTime: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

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

  it("write 把 payload 全字段显式映射为 Prisma 创建输入", async () => {
    const data = makePayload();
    await writer.write(data);
    expect(create).toHaveBeenCalledWith({ data });
  });

  it("writeDeadLetter 把 BigInt 转字符串后存入 JSON 字段", async () => {
    await writer.writeDeadLetter(makePayload(), "db down", 3);

    const call = deadLetterCreate.mock.calls[0]?.[0] as {
      data: { payload: Record<string, unknown>; error: string; attempts: number };
    };
    expect(call.data.error).toBe("db down");
    expect(call.data.attempts).toBe(3);
    expect(call.data.payload).toMatchObject({
      userId: "1",
      deptId: "10",
      username: "admin",
      operationTime: "2026-01-01T00:00:00.000Z",
    });
  });

  it("writeDeadLetter 截断超长错误信息", async () => {
    await writer.writeDeadLetter(makePayload(), "x".repeat(5_000), 3);

    const stored = deadLetterCreate.mock.calls[0]?.[0].data.error as string;
    expect(stored).toHaveLength(4_000);
  });

  it("writeDeadLetter 写入失败时向上抛出，供调用方计为丢失", async () => {
    deadLetterCreate.mockRejectedValueOnce(new Error("still down"));

    await expect(
      writer.writeDeadLetter(makePayload(), "db down", 3),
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

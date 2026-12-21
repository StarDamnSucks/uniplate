import { CACHE_TTL, type OperationLogPayload } from "@uniplate/server-core";

import { PrismaOperationLogWriter } from "../operation-log-writer.service";

/** 固定的投递幂等键，便于断言重试复用同一个值 */
const DELIVERY_KEY = "test-delivery-key";

/** 构造完整操作日志 payload */
function makePayload(
  overrides: Partial<OperationLogPayload> = {},
): OperationLogPayload {
  return {
    deliveryKey: DELIVERY_KEY,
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
  const createMany = vi.fn().mockResolvedValue({ count: 1 });
  const deadLetterCreateMany = vi.fn().mockResolvedValue({ count: 1 });
  const findUnique = vi
    .fn()
    .mockResolvedValue({ deptName: "研发部门" });
  const prisma = {
    sysOperationLog: { createMany },
    sysOperationLogDeadLetter: { createMany: deadLetterCreateMany },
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

  it("write 按投递幂等键去重写入，payload 全字段显式映射", async () => {
    const data = makePayload();
    await writer.write(data);
    expect(createMany).toHaveBeenCalledWith({
      data: [data],
      skipDuplicates: true,
    });
  });

  it("写库成功但等待结果超时后重试，只会落一条记录", async () => {
    const rows = new Map<string, unknown>();
    let firstAttempt = true;
    const uniqueAwareCreateMany = vi.fn(
      async (args: {
        data: { deliveryKey: string }[];
        skipDuplicates?: boolean;
      }) => {
        for (const row of args.data) {
          if (!rows.has(row.deliveryKey)) rows.set(row.deliveryKey, row);
        }
        // 第一次：数据库已提交，但客户端等待结果时连接超时
        if (firstAttempt) {
          firstAttempt = false;
          throw new Error("connection timeout");
        }
        return { count: 1 };
      },
    );
    const timeoutWriter = new PrismaOperationLogWriter(
      { sysOperationLog: { createMany: uniqueAwareCreateMany } } as never,
      cache as never,
    );
    const data = makePayload();

    await expect(timeoutWriter.write(data)).rejects.toThrow(
      "connection timeout",
    );
    await expect(timeoutWriter.write(data)).resolves.toBeUndefined();

    expect(uniqueAwareCreateMany).toHaveBeenCalledTimes(2);
    expect(uniqueAwareCreateMany.mock.calls[1]?.[0].data[0]?.deliveryKey).toBe(
      DELIVERY_KEY,
    );
    expect(rows.size).toBe(1);
  });

  it("writeDeadLetter 把 BigInt 转字符串后存入 JSON 字段", async () => {
    await writer.writeDeadLetter(makePayload(), "db down", 3);

    const call = deadLetterCreateMany.mock.calls[0]?.[0] as {
      data: {
        deliveryKey: string;
        payload: Record<string, unknown>;
        error: string;
        attempts: number;
      }[];
      skipDuplicates: boolean;
    };
    expect(call.skipDuplicates).toBe(true);
    const row = call.data[0]!;
    expect(row.deliveryKey).toBe(DELIVERY_KEY);
    expect(row.error).toBe("db down");
    expect(row.attempts).toBe(3);
    expect(row.payload).toMatchObject({
      userId: "1",
      deptId: "10",
      username: "admin",
      operationTime: "2026-01-01T00:00:00.000Z",
    });
  });

  it("writeDeadLetter 截断超长错误信息", async () => {
    await writer.writeDeadLetter(makePayload(), "x".repeat(5_000), 3);

    const stored = deadLetterCreateMany.mock.calls[0]?.[0].data[0]
      .error as string;
    expect(stored).toHaveLength(4_000);
  });

  it("writeDeadLetter 写入失败时向上抛出，供调用方计为丢失", async () => {
    deadLetterCreateMany.mockRejectedValueOnce(new Error("still down"));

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
      sysOperationLog: { createMany: vi.fn() },
    };
    const w = new PrismaOperationLogWriter(prisma as never, cache as never);
    await expect(w.getDeptName("99")).resolves.toBe("");
  });
});

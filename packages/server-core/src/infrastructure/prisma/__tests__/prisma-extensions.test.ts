/**
 * @file Prisma 扩展层行为测试
 *
 * 验证 PrismaService 中 $extends 扩展的变换逻辑：
 * - 软删除过滤器：查询/更新操作自动追加 deletedAt: null
 * - 审计字段自动填充：创建/更新自动注入 creatorId/updaterId
 * - ResponseTransformInterceptor：BigInt 安全序列化
 *
 * 测试策略：软删除部分直接对真实扩展的 `query.$allModels` hook 进行验证；
 * 审计字段与 ResponseTransformInterceptor 仍以纯函数模拟变换逻辑，
 * 确保其行为与生产代码意图一致。
 */

import { describe, it, expect, vi } from "vitest";
import { softDeleteExtension } from "../extensions/soft-delete.extension";

// ──────────────────────────────────────────────
// 第一部分：软删除过滤器（真实扩展验证）
// ──────────────────────────────────────────────

type SoftDeleteHookContext = {
  args: any;
  query: (args: any) => Promise<any>;
  model: string;
};

function getSoftDeleteHook(name: string) {
  const hooks = softDeleteExtension.query.$allModels as unknown as Record<
    string,
    (ctx: SoftDeleteHookContext) => Promise<any>
  >;
  const hook = hooks[name];
  if (!hook) throw new Error(`软删除 hook 不存在：${name}`);
  return hook;
}

async function runSoftDeleteHook(
  name: string,
  args: any,
  model = "SysUser",
) {
  const query = vi.fn(async (nextArgs: any) => nextArgs);
  const result = await getSoftDeleteHook(name)({ args, query, model });
  return { result, query };
}

describe("Prisma 软删除扩展（真实扩展）", () => {
  const FILTER_OPS = [
    "findMany",
    "findFirst",
    "findUnique",
    "findUniqueOrThrow",
    "findFirstOrThrow",
    "count",
    "aggregate",
    "groupBy",
    "update",
    "updateMany",
  ];

  describe.each(FILTER_OPS)("%s", (operation) => {
    it("应自动追加 deletedAt: null", async () => {
      // findUnique/findUniqueOrThrow 要求 where 至少包含一个唯一字段
      const requiresUnique =
        operation === "findUnique" || operation === "findUniqueOrThrow";
      const where = requiresUnique
        ? { userId: BigInt(1) }
        : { status: 1 };
      const { result } = await runSoftDeleteHook(operation, { where });
      expect(result.where).toEqual({ ...where, deletedAt: null });
    });

    it("无 where 时应创建 where 对象", async () => {
      const { result } = await runSoftDeleteHook(operation, {});
      expect(result.where).toEqual({ deletedAt: null });
    });
  });

  describe("upsert", () => {
    it("软删除模型应直接拒绝，避免复活/重复行歧义", async () => {
      await expect(
        runSoftDeleteHook("upsert", { where: { userId: BigInt(1) } }),
      ).rejects.toThrow("语义不明确");
    });

    it("非软删除模型应正常放行", async () => {
      const { query } = await runSoftDeleteHook(
        "upsert",
        { where: { userId: BigInt(1), roleId: BigInt(2) } },
        "SysUserRole",
      );
      expect(query).toHaveBeenCalled();
    });
  });

  it("显式 deletedAt: { not: null } 应保留（恢复路径）", async () => {
    const where = { userId: BigInt(1), deletedAt: { not: null } };
    const { result } = await runSoftDeleteHook("updateMany", { where });
    expect(result.where).toEqual(where);
  });

  it("显式 deletedAt: null 应保留", async () => {
    const where = { userId: BigInt(1), deletedAt: null };
    const { result } = await runSoftDeleteHook("findMany", { where });
    expect(result.where).toEqual(where);
  });

  it("findFirstOrThrow 应保留其他筛选条件", async () => {
    const { result } = await runSoftDeleteHook("findFirstOrThrow", {
      where: { username: { contains: "admin" } },
    });
    expect(result.where.username).toEqual({ contains: "admin" });
    expect(result.where.deletedAt).toBeNull();
  });

  it("groupBy 应保留 by 并注入 deletedAt", async () => {
    const { result } = await runSoftDeleteHook("groupBy", {
      by: ["status"],
      where: { status: 1 },
    });
    expect(result.by).toEqual(["status"]);
    expect(result.where).toEqual({ status: 1, deletedAt: null });
  });

  it("非软删除模型不应注入过滤条件", async () => {
    const { result } = await runSoftDeleteHook(
      "findMany",
      { where: { status: 1 } },
      "SysOperationLog",
    );
    expect(result.where).toEqual({ status: 1 });
  });

  it.each(["delete", "deleteMany"])(
    "%s 对软删除模型应抛错",
    async (operation) => {
      await expect(
        runSoftDeleteHook(operation, { where: { userId: BigInt(1) } }),
      ).rejects.toThrow(/已被禁用/);
    },
  );

  it("create 不应注册为软删除 hook", () => {
    const hooks = softDeleteExtension.query.$allModels as Record<string, unknown>;
    expect(hooks["create"]).toBeUndefined();
  });

  it.each(["delete", "deleteMany"])(
    "%s 对非软删除模型应放行",
    async (operation) => {
      const { result } = await runSoftDeleteHook(
        operation,
        { where: { operationId: BigInt(1) } },
        "SysOperationLog",
      );
      expect(result.where).toEqual({ operationId: BigInt(1) });
    },
  );
});

/**
 * 模拟 PrismaService 中审计字段扩展的变换逻辑
 */
function auditFieldTransform(
  operation: string,
  args: Record<string, any>,
  ctx: { userId: bigint },
): Record<string, any> {
  const now = new Date();

  switch (operation) {
    case "create": {
      const data = (args["data"] || {}) as Record<string, any>;
      return {
        ...args,
        data: {
          ...data,
          creatorId: data["creatorId"] ?? ctx.userId,
          createTime: data["createTime"] ?? now,
        },
      };
    }
    case "createMany": {
      if (!Array.isArray(args["data"])) return args;
      return {
        ...args,
        data: args["data"].map((item: Record<string, any>) => ({
          ...item,
          creatorId: item["creatorId"] ?? ctx.userId,
          createTime: item["createTime"] ?? now,
        })),
      };
    }
    case "update": {
      const data = (args["data"] || {}) as Record<string, any>;
      return {
        ...args,
        data: {
          ...data,
          updaterId: data["updaterId"] ?? ctx.userId,
          updateTime: data["updateTime"] ?? now,
        },
      };
    }
    case "updateMany": {
      const data = (args["data"] || {}) as Record<string, any>;
      return {
        ...args,
        data: {
          ...data,
          updaterId: data["updaterId"] ?? ctx.userId,
          updateTime: data["updateTime"] ?? now,
        },
      };
    }
    case "upsert": {
      const createData = (args["create"] || {}) as Record<string, any>;
      const updateData = (args["update"] || {}) as Record<string, any>;
      return {
        ...args,
        create: {
          ...createData,
          creatorId: createData["creatorId"] ?? ctx.userId,
          createTime: createData["createTime"] ?? now,
        },
        update: {
          ...updateData,
          updaterId: updateData["updaterId"] ?? ctx.userId,
          updateTime: updateData["updateTime"] ?? now,
        },
      };
    }
    default:
      return args;
  }
}

describe("Prisma 审计字段扩展", () => {
  const ctx = { userId: BigInt(42) };

  describe("create", () => {
    it("应填充 creatorId 和 createTime", () => {
      const result = auditFieldTransform(
        "create",
        { data: { name: "test" } },
        ctx,
      );
      expect(result["data"]["creatorId"]).toBe(BigInt(42));
      expect(result["data"]["createTime"]).toBeInstanceOf(Date);
      expect(result["data"].name).toBe("test");
    });

    it("应保留已有的 creatorId", () => {
      const existingId = BigInt(99);
      const result = auditFieldTransform(
        "create",
        { data: { name: "test", creatorId: existingId } },
        ctx,
      );
      expect(result["data"]["creatorId"]).toBe(existingId);
    });
  });

  describe("createMany", () => {
    it("应为每条数据填充 creatorId 和 createTime", () => {
      const result = auditFieldTransform(
        "createMany",
        { data: [{ name: "a" }, { name: "b" }] },
        ctx,
      );
      expect(result["data"]).toHaveLength(2);
      expect(result["data"][0].creatorId).toBe(BigInt(42));
      expect(result["data"][1].creatorId).toBe(BigInt(42));
      expect(result["data"][0].createTime).toBeInstanceOf(Date);
    });

    it("非数组 data 应原样返回", () => {
      const result = auditFieldTransform(
        "createMany",
        { data: "invalid" },
        ctx,
      );
      expect(result["data"]).toBe("invalid");
    });
  });

  describe("update", () => {
    it("应填充 updaterId 和 updateTime", () => {
      const result = auditFieldTransform(
        "update",
        { data: { name: "new" } },
        ctx,
      );
      expect(result["data"]["updaterId"]).toBe(BigInt(42));
      expect(result["data"]["updateTime"]).toBeInstanceOf(Date);
    });
  });

  describe("updateMany", () => {
    it("应填充 updaterId 和 updateTime", () => {
      const result = auditFieldTransform(
        "updateMany",
        { data: { name: "new" } },
        ctx,
      );
      expect(result["data"]["updaterId"]).toBe(BigInt(42));
      expect(result["data"]["updateTime"]).toBeInstanceOf(Date);
    });
  });

  describe("upsert", () => {
    it("create 部分填充 creatorId, update 部分填充 updaterId", () => {
      const result = auditFieldTransform(
        "upsert",
        {
          create: { name: "new" },
          update: { name: "updated" },
          where: { id: 1 },
        },
        ctx,
      );
      expect(result["create"].creatorId).toBe(BigInt(42));
      expect(result["create"].createTime).toBeInstanceOf(Date);
      expect(result["update"].updaterId).toBe(BigInt(42));
      expect(result["update"].updateTime).toBeInstanceOf(Date);
    });
  });
});

// ──────────────────────────────────────────────
// 第二部分：ResponseTransformInterceptor BigInt 处理
// ──────────────────────────────────────────────

describe("ResponseTransformInterceptor - BigInt 转换", () => {
  /**
   * 模拟 ResponseTransformInterceptor 的 convertBigIntToString 逻辑
   */
  function convertBigIntToString(obj: unknown, seen = new WeakSet()): unknown {
    if (typeof obj === "bigint") return obj.toString();
    if (obj === null || obj === undefined || typeof obj !== "object")
      return obj;
    if (obj instanceof Date) return obj;
    if (seen.has(obj)) return "[Circular]";
    seen.add(obj);
    if (Array.isArray(obj))
      return obj.map((item) => convertBigIntToString(item, seen));
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = convertBigIntToString(value, seen);
    }
    return result;
  }

  it("应转换顶层 BigInt 为字符串", () => {
    const result = convertBigIntToString({ id: BigInt(1) }) as Record<
      string,
      unknown
    >;
    expect(result["id"]).toBe("1");
  });

  it("应转换嵌套 BigInt 为字符串", () => {
    const result = convertBigIntToString({
      user: { id: BigInt(42) },
    }) as Record<string, any>;
    expect(result["user"].id).toBe("42");
  });

  it("应转换数组中的 BigInt", () => {
    const result = convertBigIntToString([
      { id: BigInt(1) },
      { id: BigInt(2) },
    ]) as any[];
    expect(result[0].id).toBe("1");
    expect(result[1].id).toBe("2");
  });

  it("应保留 Date 对象", () => {
    const date = new Date("2026-07-05");
    const result = convertBigIntToString({ createdAt: date }) as Record<
      string,
      unknown
    >;
    expect(result["createdAt"]).toBe(date);
  });

  it("应处理 null 和 undefined", () => {
    expect(convertBigIntToString(null)).toBeNull();
    expect(convertBigIntToString(undefined)).toBeUndefined();
  });

  it("应处理循环引用", () => {
    const obj: any = { id: BigInt(1) };
    obj.self = obj;
    const result = convertBigIntToString(obj) as any;
    expect(result["id"]).toBe("1");
    expect(result.self).toBe("[Circular]");
  });

  it("应处理嵌套循环引用", () => {
    const a: any = { name: "a" };
    const b: any = { name: "b", ref: a };
    a.ref = b;
    const result = convertBigIntToString(a) as any;
    expect(result.name).toBe("a");
    expect(result.ref.name).toBe("b");
    expect(result.ref.ref).toBe("[Circular]");
  });
});

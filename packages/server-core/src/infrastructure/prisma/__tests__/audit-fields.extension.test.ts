/**
 * @file 审计字段扩展测试
 */
import { Logger } from "@nestjs/common";
import { requestContextStore } from "../../../common/request-context";
import { auditFieldsExtension } from "../extensions/audit-fields.extension";

type HookName = "create" | "createMany" | "update" | "updateMany" | "upsert";
type QueryMock = ReturnType<typeof vi.fn>;

/** 含全部四个审计字段的模型 */
const FULL_AUDIT_MODEL = "SysUser";
/** 仅含 createTime 的模型（必须逐字段判断，不能多注入不存在的字段） */
const CREATE_TIME_ONLY_MODEL = "SysOperationLogDeadLetter";
/** 不含任何审计字段的模型 */
const NO_AUDIT_MODEL = "SysLoginInfo";

function makeQuery(): QueryMock {
  return vi.fn().mockResolvedValue({});
}

function callHook(
  hook: HookName,
  model: string,
  args: unknown,
  query: QueryMock,
) {
  const hooks = auditFieldsExtension.query.$allModels as unknown as Record<
    HookName,
    (input: never) => unknown
  >;
  return hooks[hook]({ model, operation: hook, args, query } as never);
}

function runWithUser<T>(userId: string, fn: () => T): T {
  return requestContextStore.run({ userId, username: "tester" }, fn);
}

function queryArgs(query: QueryMock): Record<string, unknown> {
  return query.mock.calls[0]![0] as Record<string, unknown>;
}

function dataOf(query: QueryMock): unknown {
  return queryArgs(query)["data"];
}

describe("auditFieldsExtension", () => {
  let debug: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    debug = vi.spyOn(Logger.prototype, "debug").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("扩展名为 audit-fields", () => {
    expect(auditFieldsExtension.name).toBe("audit-fields");
  });

  it("缺少请求上下文时跳过填充并记录包含模型名的 debug 日志", async () => {
    const query = makeQuery();
    const args = { data: { username: "test" } };

    await callHook("create", FULL_AUDIT_MODEL, args, query);

    expect(debug).toHaveBeenCalledWith(
      "审计字段未填充：SysUser 缺少有效请求上下文",
    );
    expect(
      (debug.mock.contexts[0] as { context?: string } | undefined)?.context,
    ).toBe("AuditFieldsExtension");
    expect(query).toHaveBeenCalledWith({ data: { username: "test" } });
  });

  it("非数字 userId 不视为有效上下文，不注入审计字段", async () => {
    const query = makeQuery();
    const args = { data: { username: "test" } };

    await runWithUser("not-a-number", () =>
      callHook("create", FULL_AUDIT_MODEL, args, query),
    );

    expect(debug).toHaveBeenCalledWith(
      "审计字段未填充：SysUser 缺少有效请求上下文",
    );
    expect(query).toHaveBeenCalledWith({ data: { username: "test" } });
  });

  it("无审计字段的模型即使缺少上下文也直接透传且不记录 debug", async () => {
    const query = makeQuery();
    const args = { data: { id: 1n } };

    await callHook("create", NO_AUDIT_MODEL, args, query);

    expect(query).toHaveBeenCalledWith({ data: { id: 1n } });
    expect(debug).not.toHaveBeenCalled();
  });

  it("未知模型按无审计字段模型处理", async () => {
    const query = makeQuery();
    const args = { data: { id: 1n } };

    await runWithUser("42", () =>
      callHook("create", "NotAModel", args, query),
    );

    expect(query).toHaveBeenCalledWith({ data: { id: 1n } });
    expect(debug).not.toHaveBeenCalled();
  });

  describe("create", () => {
    it("在完整模型上填充 creatorId/createTime 并保留其余字段", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "create",
          FULL_AUDIT_MODEL,
          { data: { username: "test" } },
          query,
        ),
      );

      expect(dataOf(query)).toEqual({
        username: "test",
        creatorId: 42n,
        createTime: expect.any(Date),
      });
      expect(debug).not.toHaveBeenCalled();
    });

    it("对仅含 createTime 的模型只补 createTime，不注入 creatorId", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "create",
          CREATE_TIME_ONLY_MODEL,
          { data: { id: 1n } },
          query,
        ),
      );

      expect(dataOf(query)).toEqual({
        id: 1n,
        createTime: expect.any(Date),
      });
    });

    it("保留显式传入的 creatorId（含 0n）与 createTime", async () => {
      const fixed = new Date("2026-01-01T00:00:00.000Z");
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "create",
          FULL_AUDIT_MODEL,
          {
            data: { username: "test", creatorId: 0n, createTime: fixed },
          },
          query,
        ),
      );

      expect(dataOf(query)).toEqual({
        username: "test",
        creatorId: 0n,
        createTime: fixed,
      });
    });

    it("args 缺少 data 时仍填充默认审计字段对象", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook("create", FULL_AUDIT_MODEL, {}, query),
      );

      expect(dataOf(query)).toEqual({
        creatorId: 42n,
        createTime: expect.any(Date),
      });
    });

    it("清楚区分创建字段与更新字段：create 不注入 updaterId/updateTime", async () => {
      const query = makeQuery();

      await runWithUser("7", () =>
        callHook("create", FULL_AUDIT_MODEL, { data: {} }, query),
      );

      const data = dataOf(query) as Record<string, unknown>;
      expect(data).not.toHaveProperty("updaterId");
      expect(data).not.toHaveProperty("updateTime");
    });
  });

  describe("createMany", () => {
    it("单对象 data 保持对象形状并填充 creatorId/createTime", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "createMany",
          FULL_AUDIT_MODEL,
          { data: { username: "a" } },
          query,
        ),
      );

      expect(dataOf(query)).toEqual({
        username: "a",
        creatorId: 42n,
        createTime: expect.any(Date),
      });
    });

    it("数组逐行填充并保留每行显式值（含 creatorId=0n）", async () => {
      const fixed = new Date("2026-02-02T00:00:00.000Z");
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "createMany",
          FULL_AUDIT_MODEL,
          {
            data: [
              { username: "a", creatorId: 0n },
              { username: "b", createTime: fixed },
            ],
          },
          query,
        ),
      );

      expect(dataOf(query)).toEqual([
        { username: "a", creatorId: 0n, createTime: expect.any(Date) },
        { username: "b", creatorId: 42n, createTime: fixed },
      ]);
    });

    it("对仅含 createTime 的模型逐行只补 createTime", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "createMany",
          CREATE_TIME_ONLY_MODEL,
          { data: [{ id: 1n }, { id: 2n }] },
          query,
        ),
      );

      expect(dataOf(query)).toEqual([
        { id: 1n, createTime: expect.any(Date) },
        { id: 2n, createTime: expect.any(Date) },
      ]);
    });

    it("无审计字段模型直接透传", async () => {
      const query = makeQuery();
      const args = { data: [{ id: 1n }] };

      await runWithUser("42", () =>
        callHook("createMany", NO_AUDIT_MODEL, args, query),
      );

      expect(query).toHaveBeenCalledWith(args);
    });

    it("无审计字段模型缺少上下文时直接透传且不记录 debug", async () => {
      const query = makeQuery();
      const args = { data: [{ id: 1n }] };

      await callHook("createMany", NO_AUDIT_MODEL, args, query);

      expect(query).toHaveBeenCalledWith(args);
      expect(debug).not.toHaveBeenCalled();
    });

    it("无 data 或缺少上下文时原样透传", async () => {
      const noDataQuery = makeQuery();
      await runWithUser("42", () =>
        callHook("createMany", FULL_AUDIT_MODEL, {}, noDataQuery),
      );
      expect(noDataQuery).toHaveBeenCalledWith({});

      const noContextQuery = makeQuery();
      const args = { data: [{ username: "a" }] };
      await callHook("createMany", FULL_AUDIT_MODEL, args, noContextQuery);
      expect(noContextQuery).toHaveBeenCalledWith(args);
      expect(debug).toHaveBeenCalledWith(
        "审计字段未填充：SysUser 缺少有效请求上下文",
      );
    });
  });

  describe.each(["update", "updateMany"] as const)("%s", (hook) => {
    it("填充 updaterId/updateTime 且不注入创建字段", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          hook,
          FULL_AUDIT_MODEL,
          { data: { nickname: "new" } },
          query,
        ),
      );

      expect(dataOf(query)).toEqual({
        nickname: "new",
        updaterId: 42n,
        updateTime: expect.any(Date),
      });
    });

    it("保留显式传入的 updaterId（含 0n）与 updateTime", async () => {
      const fixed = new Date("2026-03-03T00:00:00.000Z");
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          hook,
          FULL_AUDIT_MODEL,
          {
            data: { nickname: "new", updaterId: 0n, updateTime: fixed },
          },
          query,
        ),
      );

      expect(dataOf(query)).toEqual({
        nickname: "new",
        updaterId: 0n,
        updateTime: fixed,
      });
    });

    it("args 缺少 data 时仍填充默认审计字段对象", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(hook, FULL_AUDIT_MODEL, {}, query),
      );

      expect(dataOf(query)).toEqual({
        updaterId: 42n,
        updateTime: expect.any(Date),
      });
    });

    it("仅含 createTime 的模型不注入 updaterId/updateTime", async () => {
      const query = makeQuery();
      const args = { data: { id: 1n } };

      await runWithUser("42", () =>
        callHook(hook, CREATE_TIME_ONLY_MODEL, args, query),
      );

      expect(query).toHaveBeenCalledWith(args);
    });

    it("无审计字段模型直接透传且不记录 debug", async () => {
      const query = makeQuery();
      const args = { data: { id: 1n } };

      await callHook(hook, NO_AUDIT_MODEL, args, query);

      expect(query).toHaveBeenCalledWith(args);
      expect(debug).not.toHaveBeenCalled();
    });

    it("缺少上下文时原样透传并记录 debug", async () => {
      const query = makeQuery();
      const args = { data: { nickname: "new" } };

      await callHook(hook, FULL_AUDIT_MODEL, args, query);

      expect(query).toHaveBeenCalledWith(args);
      expect(debug).toHaveBeenCalledWith(
        "审计字段未填充：SysUser 缺少有效请求上下文",
      );
    });
  });

  describe("upsert", () => {
    it("create 部分补创建字段，update 部分补更新字段", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "upsert",
          FULL_AUDIT_MODEL,
          {
            create: { username: "a" },
            update: { nickname: "b" },
          },
          query,
        ),
      );

      const args = queryArgs(query) as {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      };
      expect(args.create).toEqual({
        username: "a",
        creatorId: 42n,
        createTime: expect.any(Date),
      });
      expect(args.update).toEqual({
        nickname: "b",
        updaterId: 42n,
        updateTime: expect.any(Date),
      });
    });

    it("保留显式传入的创建/更新审计字段", async () => {
      const created = new Date("2026-04-04T00:00:00.000Z");
      const updated = new Date("2026-05-05T00:00:00.000Z");
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "upsert",
          FULL_AUDIT_MODEL,
          {
            create: { creatorId: 0n, createTime: created },
            update: { updaterId: 0n, updateTime: updated },
          },
          query,
        ),
      );

      const args = queryArgs(query) as {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      };
      expect(args.create).toEqual({ creatorId: 0n, createTime: created });
      expect(args.update).toEqual({ updaterId: 0n, updateTime: updated });
    });

    it("缺少 create/update 时分别填充默认审计字段", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook("upsert", FULL_AUDIT_MODEL, {}, query),
      );

      const args = queryArgs(query) as {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      };
      expect(args.create).toEqual({
        creatorId: 42n,
        createTime: expect.any(Date),
      });
      expect(args.update).toEqual({
        updaterId: 42n,
        updateTime: expect.any(Date),
      });
    });

    it("仅含 createTime 的模型只在 create 部分补 createTime", async () => {
      const query = makeQuery();

      await runWithUser("42", () =>
        callHook(
          "upsert",
          CREATE_TIME_ONLY_MODEL,
          { create: { id: 1n }, update: { id: 2n } },
          query,
        ),
      );

      const args = queryArgs(query) as {
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      };
      expect(args.create).toEqual({ id: 1n, createTime: expect.any(Date) });
      expect(args.update).toEqual({ id: 2n });
    });

    it("无审计字段模型直接透传且不记录 debug", async () => {
      const query = makeQuery();
      const args = {
        create: { id: 1n },
        update: { id: 2n },
      };

      await callHook("upsert", NO_AUDIT_MODEL, args, query);

      expect(query).toHaveBeenCalledWith(args);
      expect(debug).not.toHaveBeenCalled();
    });

    it("缺少上下文时原样透传并记录 debug", async () => {
      const query = makeQuery();
      const args = {
        create: { username: "a" },
        update: { nickname: "b" },
      };

      await callHook("upsert", FULL_AUDIT_MODEL, args, query);

      expect(query).toHaveBeenCalledWith(args);
      expect(debug).toHaveBeenCalledWith(
        "审计字段未填充：SysUser 缺少有效请求上下文",
      );
    });
  });
});

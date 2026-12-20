/**
 * @file Prisma 审计字段扩展行为测试
 *
 * 直接调用真实 auditFieldsExtension 的 $allModels hook，并临时向
 * Prisma.dmmf.datamodel.models 追加合成模型，覆盖字段存在/缺失、
 * creator/updater 组合、显式值保留以及请求上下文缺失等分支。
 */

import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requestContextStore } from "../../../../common/request-context";
import { auditFieldsExtension } from "../audit-fields.extension";

type DmmfModel = { name: string; fields?: Array<{ name: string }> };
type AuditArgs = {
  name?: unknown;
  creatorId?: unknown;
  createTime?: unknown;
  updaterId?: unknown;
  updateTime?: unknown;
  id?: unknown;
  data?: unknown;
  create?: unknown;
  update?: unknown;
  where?: unknown;
  [key: string]: unknown;
};
type AuditHook = (ctx: {
  model: string;
  args: AuditArgs;
  query: (args: AuditArgs) => Promise<AuditArgs>;
}) => Promise<AuditArgs>;

const auditHooks = auditFieldsExtension.query.$allModels as unknown as Record<
  string,
  AuditHook
>;

const OPERATIONS = [
  "create",
  "createMany",
  "update",
  "updateMany",
  "upsert",
] as const;

const MODELS = {
  all: "Audit332AllFields",
  creatorOnly: "Audit332CreatorOnly",
  createTimeOnly: "Audit332CreateTimeOnly",
  createFields: "Audit332CreateFields",
  updaterOnly: "Audit332UpdaterOnly",
  updateTimeOnly: "Audit332UpdateTimeOnly",
  updateFields: "Audit332UpdateFields",
  none: "Audit332NoAuditFields",
  noFieldsProp: "Audit332NoFieldsProp",
  unknown: "Audit332UnknownModel",
} as const;

/** 仅用于测试的合成 DMMF 模型；模型名带 Audit332 前缀避免与其他用例缓存冲突 */
function modelDef(name: string, fields?: string[]): DmmfModel {
  return {
    name,
    ...(fields === undefined
      ? {}
      : { fields: fields.map((fieldName) => ({ name: fieldName })) }),
  };
}

const syntheticModels: DmmfModel[] = [
  modelDef(MODELS.all, ["creatorId", "createTime", "updaterId", "updateTime"]),
  modelDef(MODELS.creatorOnly, ["creatorId"]),
  modelDef(MODELS.createTimeOnly, ["createTime"]),
  modelDef(MODELS.createFields, ["creatorId", "createTime"]),
  modelDef(MODELS.updaterOnly, ["updaterId"]),
  modelDef(MODELS.updateTimeOnly, ["updateTime"]),
  modelDef(MODELS.updateFields, ["updaterId", "updateTime"]),
  modelDef(MODELS.none, ["id", "name"]),
  modelDef(MODELS.noFieldsProp),
];

const dmmfModels = Prisma.dmmf.datamodel.models as unknown as DmmfModel[];
let originalModelCount = 0;

/** 按操作生成最小写入参数，供无上下文/无字段等原样放行用例复用 */
function baseArgs(
  operation: (typeof OPERATIONS)[number],
  data: AuditArgs = { name: "x" },
): AuditArgs {
  if (operation === "createMany") return { data: [{ ...data }] };
  if (operation === "upsert") {
    return {
      create: { ...data },
      update: { ...data },
      where: { id: 1n },
    };
  }
  return { data: { ...data }, where: { id: 1n } };
}

/** 通过真实扩展 hook 执行一次写入，可选注入请求上下文（null 表示无上下文） */
async function runAuditHook(
  operation: string,
  model: string,
  args: AuditArgs,
  userId: string | null = "42",
) {
  const query = vi.fn(async (nextArgs: AuditArgs) => nextArgs);
  const hook = auditHooks[operation];
  if (!hook) throw new Error(`审计 hook 不存在：${operation}`);
  const invoke = () => hook({ model, args, query });
  const result =
    userId === null
      ? await invoke()
      : await requestContextStore.run({ userId, username: "tester" }, invoke);
  return { result, query, args };
}

function dataOf(result: AuditArgs, key = "data"): AuditArgs {
  return result[key] as AuditArgs;
}

describe("Prisma 审计字段扩展（真实扩展）", () => {
  it("扩展名为 audit-fields", () => {
    expect(auditFieldsExtension.name).toBe("audit-fields");
  });

  beforeAll(() => {
    originalModelCount = dmmfModels.length;
    dmmfModels.push(...syntheticModels);
  });

  afterAll(() => {
    dmmfModels.splice(originalModelCount);
  });

  beforeEach(() => {
    vi.spyOn(Logger.prototype, "debug").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("DMMF 字段探测", () => {
    it.each([
      ["无审计字段模型", MODELS.none],
      ["DMMF 缺少 fields 的模型", MODELS.noFieldsProp],
      ["DMMF 未注册的模型", MODELS.unknown],
    ])("%s：各写入 hook 原样放行", async (_label, model) => {
      for (const operation of OPERATIONS) {
        const args = baseArgs(operation);
        const snapshot = structuredClone(args);
        const { result, query } = await runAuditHook(operation, model, args);
        expect(query).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledWith(args);
        expect(result).toEqual(snapshot);
      }
    });
  });

  describe("create", () => {
    it.each([
      [MODELS.creatorOnly, true, false],
      [MODELS.createTimeOnly, false, true],
      [MODELS.createFields, true, true],
      [MODELS.all, true, true],
    ])(
      "只填充模型实际存在的创建审计字段：%s",
      async (model, hasCreator, hasTime) => {
        const { result, query } = await runAuditHook("create", model, {
          data: { name: "row" },
        });
        expect(query).toHaveBeenCalledTimes(1);
        const data = dataOf(result);
        expect(data.name).toBe("row");
        expect(Object.hasOwn(data, "creatorId")).toBe(hasCreator);
        if (hasCreator) expect(data.creatorId).toBe(42n);
        expect(Object.hasOwn(data, "createTime")).toBe(hasTime);
        if (hasTime) expect(data.createTime).toBeInstanceOf(Date);
        expect(data).not.toHaveProperty("updaterId");
        expect(data).not.toHaveProperty("updateTime");
      },
    );

    it("保留显式提供的 creatorId/createTime，仅补缺失字段", async () => {
      const existingId = 99n;
      const existingTime = new Date("2026-01-01T00:00:00.000Z");

      const full = await runAuditHook("create", MODELS.all, {
        data: { creatorId: existingId, createTime: existingTime },
      });
      expect(dataOf(full.result).creatorId).toBe(existingId);
      expect(dataOf(full.result).createTime).toBe(existingTime);

      const partialId = await runAuditHook("create", MODELS.all, {
        data: { creatorId: existingId },
      });
      expect(dataOf(partialId.result).creatorId).toBe(existingId);
      expect(dataOf(partialId.result).createTime).toBeInstanceOf(Date);

      const partialTime = await runAuditHook("create", MODELS.all, {
        data: { createTime: existingTime },
      });
      expect(dataOf(partialTime.result).creatorId).toBe(42n);
      expect(dataOf(partialTime.result).createTime).toBe(existingTime);
    });

    it("保留显式提供的 0n creatorId（不能被默认审计用户覆盖）", async () => {
      const { result } = await runAuditHook("create", MODELS.all, {
        data: { creatorId: 0n },
      });
      expect(dataOf(result).creatorId).toBe(0n);
    });

    it("args 缺少 data 时也能补全审计字段", async () => {
      const { result, query } = await runAuditHook("create", MODELS.all, {});
      expect(query).toHaveBeenCalledTimes(1);
      const data = dataOf(result);
      expect(data.creatorId).toBe(42n);
      expect(data.createTime).toBeInstanceOf(Date);
    });
  });

  describe("createMany", () => {
    it("数组 data 逐行填充，保留显式值", async () => {
      const existingTime = new Date("2026-02-02T00:00:00.000Z");
      const { result, query } = await runAuditHook("createMany", MODELS.all, {
        data: [
          { name: "a" },
          { name: "b", creatorId: 7n },
          { name: "c", creatorId: 8n, createTime: existingTime },
        ],
      });
      expect(query).toHaveBeenCalledTimes(1);
      const rows = result.data as AuditArgs[];
      expect(Array.isArray(rows)).toBe(true);
      expect(rows).toHaveLength(3);
      expect(rows[0]).toMatchObject({ name: "a", creatorId: 42n });
      expect(rows[0]!.createTime).toBeInstanceOf(Date);
      expect(rows[1]!.creatorId).toBe(7n);
      expect(rows[1]!.createTime).toBeInstanceOf(Date);
      expect(rows[2]!.creatorId).toBe(8n);
      expect(rows[2]!.createTime).toBe(existingTime);
    });

    it("保留显式提供的 0n creatorId", async () => {
      const { result } = await runAuditHook("createMany", MODELS.all, {
        data: [{ name: "a", creatorId: 0n }],
      });
      expect((result.data as AuditArgs[])[0]!.creatorId).toBe(0n);
    });

    it("单条对象 data 保持对象形态并填充", async () => {
      const existingTime = new Date("2026-02-02T00:00:00.000Z");
      const { result } = await runAuditHook("createMany", MODELS.all, {
        data: { name: "single", creatorId: 7n, createTime: existingTime },
      });
      const data = dataOf(result);
      expect(Array.isArray(data)).toBe(false);
      expect(data).toMatchObject({ name: "single", creatorId: 7n });
      expect(data.createTime).toBe(existingTime);
    });

    it.each([
      [MODELS.creatorOnly, true, false],
      [MODELS.createTimeOnly, false, true],
    ])("只注入模型实际存在的字段：%s", async (model, hasCreator, hasTime) => {
      const { result } = await runAuditHook("createMany", model, {
        data: [{ name: "a" }],
      });
      const row = (result.data as AuditArgs[])[0]!;
      expect(Object.hasOwn(row, "creatorId")).toBe(hasCreator);
      expect(Object.hasOwn(row, "createTime")).toBe(hasTime);
    });

    it("缺少 data 或缺少登录上下文时不填充", async () => {
      const noData = await runAuditHook("createMany", MODELS.all, {});
      expect(noData.result).toEqual({});
      expect(noData.query).toHaveBeenCalledTimes(1);

      const noUser = await runAuditHook(
        "createMany",
        MODELS.all,
        { data: [{ name: "a" }] },
        null,
      );
      expect(noUser.result).toEqual({ data: [{ name: "a" }] });
    });
  });

  describe.each(["update", "updateMany"])("%s", (operation) => {
    it("只填充模型实际存在的更新审计字段", async () => {
      const cases: Array<[string, boolean, boolean]> = [
        [MODELS.creatorOnly, false, false],
        [MODELS.createFields, false, false],
        [MODELS.updaterOnly, true, false],
        [MODELS.updateTimeOnly, false, true],
        [MODELS.updateFields, true, true],
        [MODELS.all, true, true],
      ];
      for (const [model, hasUpdater, hasTime] of cases) {
        const { result } = await runAuditHook(operation, model, {
          where: { id: 1n },
          data: { name: "new" },
        });
        const data = dataOf(result);
        expect(data.name).toBe("new");
        expect(Object.hasOwn(data, "updaterId")).toBe(hasUpdater);
        if (hasUpdater) expect(data.updaterId).toBe(42n);
        expect(Object.hasOwn(data, "updateTime")).toBe(hasTime);
        if (hasTime) expect(data.updateTime).toBeInstanceOf(Date);
        expect(data).not.toHaveProperty("creatorId");
        expect(data).not.toHaveProperty("createTime");
      }
    });

    it("args 缺少 data 时也能补全", async () => {
      const { result } = await runAuditHook(operation, MODELS.all, {});
      const data = dataOf(result);
      expect(data.updaterId).toBe(42n);
      expect(data.updateTime).toBeInstanceOf(Date);
    });

    it("保留显式提供的 updaterId/updateTime，仅补缺失字段", async () => {
      const existingId = 88n;
      const existingTime = new Date("2026-03-03T00:00:00.000Z");

      const full = await runAuditHook(operation, MODELS.all, {
        data: { updaterId: existingId, updateTime: existingTime },
      });
      expect(dataOf(full.result).updaterId).toBe(existingId);
      expect(dataOf(full.result).updateTime).toBe(existingTime);

      const partialId = await runAuditHook(operation, MODELS.all, {
        data: { updaterId: existingId },
      });
      expect(dataOf(partialId.result).updaterId).toBe(existingId);
      expect(dataOf(partialId.result).updateTime).toBeInstanceOf(Date);

      const partialTime = await runAuditHook(operation, MODELS.all, {
        data: { updateTime: existingTime },
      });
      expect(dataOf(partialTime.result).updaterId).toBe(42n);
      expect(dataOf(partialTime.result).updateTime).toBe(existingTime);
    });

    it("保留显式提供的 0n updaterId", async () => {
      const { result } = await runAuditHook(operation, MODELS.all, {
        data: { updaterId: 0n },
      });
      expect(dataOf(result).updaterId).toBe(0n);
    });
  });

  describe("upsert", () => {
    it("create/update 两部分分别只注入各自字段", async () => {
      const { result } = await runAuditHook("upsert", MODELS.all, {
        create: { name: "c" },
        update: { name: "u" },
        where: { id: 1n },
      });
      const create = dataOf(result, "create");
      const update = dataOf(result, "update");
      expect(create.name).toBe("c");
      expect(create.creatorId).toBe(42n);
      expect(create.createTime).toBeInstanceOf(Date);
      expect(create).not.toHaveProperty("updaterId");
      expect(create).not.toHaveProperty("updateTime");
      expect(update.name).toBe("u");
      expect(update.updaterId).toBe(42n);
      expect(update.updateTime).toBeInstanceOf(Date);
      expect(update).not.toHaveProperty("creatorId");
      expect(update).not.toHaveProperty("createTime");
    });

    it.each([
      [MODELS.creatorOnly, true, false, false, false],
      [MODELS.createTimeOnly, false, true, false, false],
      [MODELS.createFields, true, true, false, false],
      [MODELS.updaterOnly, false, false, true, false],
      [MODELS.updateTimeOnly, false, false, false, true],
      [MODELS.updateFields, false, false, true, true],
    ])(
      "不注入模型不存在的字段：%s",
      async (model, hasCreator, hasCreateTime, hasUpdater, hasUpdateTime) => {
        const { result } = await runAuditHook("upsert", model, {
          create: {},
          update: {},
        });
        const create = dataOf(result, "create");
        const update = dataOf(result, "update");
        expect(Object.hasOwn(create, "creatorId")).toBe(hasCreator);
        expect(Object.hasOwn(create, "createTime")).toBe(hasCreateTime);
        expect(Object.hasOwn(update, "updaterId")).toBe(hasUpdater);
        expect(Object.hasOwn(update, "updateTime")).toBe(hasUpdateTime);
      },
    );

    it("args 缺少 create/update 时按模型字段补齐", async () => {
      const { result } = await runAuditHook("upsert", MODELS.all, {});
      const create = dataOf(result, "create");
      const update = dataOf(result, "update");
      expect(create.creatorId).toBe(42n);
      expect(create.createTime).toBeInstanceOf(Date);
      expect(update.updaterId).toBe(42n);
      expect(update.updateTime).toBeInstanceOf(Date);
    });

    it("保留显式值，仅补缺失部分", async () => {
      const existingTime = new Date("2026-04-04T00:00:00.000Z");

      const full = await runAuditHook("upsert", MODELS.all, {
        create: {
          creatorId: 7n,
          createTime: existingTime,
        },
        update: {
          updaterId: 8n,
          updateTime: existingTime,
        },
      });
      expect(dataOf(full.result, "create").creatorId).toBe(7n);
      expect(dataOf(full.result, "create").createTime).toBe(existingTime);
      expect(dataOf(full.result, "update").updaterId).toBe(8n);
      expect(dataOf(full.result, "update").updateTime).toBe(existingTime);

      const partial = await runAuditHook("upsert", MODELS.all, {
        create: { creatorId: 7n },
        update: { updateTime: existingTime },
      });
      expect(dataOf(partial.result, "create").creatorId).toBe(7n);
      expect(dataOf(partial.result, "create").createTime).toBeInstanceOf(Date);
      expect(dataOf(partial.result, "update").updaterId).toBe(42n);
      expect(dataOf(partial.result, "update").updateTime).toBe(existingTime);
    });

    it("保留显式提供的 0n creatorId 与 updaterId", async () => {
      const { result } = await runAuditHook("upsert", MODELS.all, {
        create: { creatorId: 0n },
        update: { updaterId: 0n },
      });
      expect(dataOf(result, "create").creatorId).toBe(0n);
      expect(dataOf(result, "update").updaterId).toBe(0n);
    });
  });

  describe("请求上下文", () => {
    it.each(OPERATIONS)(
      "%s 对无审计字段模型在缺少上下文时直接透传且不记录 debug",
      async (operation) => {
        const debug = vi
          .spyOn(Logger.prototype, "debug")
          .mockImplementation(() => undefined);
        const args = baseArgs(operation);
        const snapshot = structuredClone(args);
        const { result, query } = await runAuditHook(
          operation,
          MODELS.none,
          args,
          null,
        );
        expect(query).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledWith(args);
        expect(result).toEqual(snapshot);
        expect(debug).not.toHaveBeenCalled();
      },
    );

    it.each(OPERATIONS)(
      "%s 在无请求上下文时不改动参数并记录 debug",
      async (operation) => {
        const debug = vi
          .spyOn(Logger.prototype, "debug")
          .mockImplementation(() => undefined);
        const args = baseArgs(operation);
        const snapshot = structuredClone(args);
        const { result, query } = await runAuditHook(
          operation,
          MODELS.all,
          args,
          null,
        );
        expect(query).toHaveBeenCalledTimes(1);
        expect(result).toEqual(snapshot);
        expect(debug).toHaveBeenCalledWith(
          `审计字段未填充：${MODELS.all} 缺少有效请求上下文`,
        );
        expect(
          (debug.mock.contexts[0] as { context?: string } | undefined)
            ?.context,
        ).toBe("AuditFieldsExtension");
      },
    );

    it("userId 为空字符串或非数字时不填充并记录 debug", async () => {
      const debug = vi
        .spyOn(Logger.prototype, "debug")
        .mockImplementation(() => undefined);
      for (const userId of ["", "not-a-number"]) {
        debug.mockClear();
        const { result } = await runAuditHook(
          "create",
          MODELS.all,
          { data: { name: "x" } },
          userId,
        );
        expect(dataOf(result)).toEqual({ name: "x" });
        expect(debug).toHaveBeenCalledWith(
          `审计字段未填充：${MODELS.all} 缺少有效请求上下文`,
        );
        expect(
          (debug.mock.contexts[0] as { context?: string } | undefined)
            ?.context,
        ).toBe("AuditFieldsExtension");
      }
    });
  });
});

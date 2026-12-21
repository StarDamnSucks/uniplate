import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createOperationLogSpoolFromEnv,
  deserializeOperationLogPayload,
  FileOperationLogSpool,
  serializeOperationLogPayload,
} from "../operation-log-spool";
import type { OperationLogPayload } from "../../interfaces/operation-log-writer";

const createPayload = (
  overrides: Partial<OperationLogPayload> = {},
): OperationLogPayload => ({
  deliveryKey: "test-delivery-key",
  businessType: 1,
  requestMethod: 1,
  requestModule: "测试模块",
  requestUrl: "/test",
  calledMethod: "testMethod",
  operatorType: 1,
  userId: 9007199254740993n,
  username: "admin",
  operatorIp: "127.0.0.1",
  operatorLocation: "",
  deptId: 10n,
  deptName: "测试部门",
  operationParam: '{"ids":[1,2]}',
  operationResult: '{"ok":true}',
  status: 1,
  errorStack: "",
  costTime: 5,
  operationTime: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

describe("操作日志 spool 编解码", () => {
  it("序列化后应保留超出安全整数范围的 BigInt 与 Date 类型", () => {
    const payload = createPayload();
    const serialized = serializeOperationLogPayload(payload);

    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    expect(parsed["userId"]).toBe("9007199254740993");
    expect(parsed["deptId"]).toBe("10");
    expect(parsed["operationTime"]).toBe("2026-01-01T00:00:00.000Z");

    const restored = deserializeOperationLogPayload(serialized);
    expect(restored).toEqual(payload);
    expect(typeof restored.userId).toBe("bigint");
    expect(restored.operationTime).toBeInstanceOf(Date);
  });

  it.each([
    ["非 JSON", "{not-json"],
    ["非对象", "[]"],
    ["缺少必需字段", JSON.stringify({ businessType: 1 })],
    ["BigInt 字段不是数字字符串", serializeOperationLogPayload(createPayload()).replace('"userId":"9007199254740993"', '"userId":"abc"')],
    ["投递幂等键不是字符串", serializeOperationLogPayload(createPayload()).replace('"deliveryKey":"test-delivery-key"', '"deliveryKey":123')],
    ["时间非法", serializeOperationLogPayload(createPayload()).replace("2026-01-01T00:00:00.000Z", "not-a-date")],
  ])("反序列化应拒绝非法数据：%s", (_name, raw) => {
    expect(() => deserializeOperationLogPayload(raw)).toThrow();
  });

  it("升级前落盘的记录缺少投递幂等键时补生成，不当作损坏文件", () => {
    const legacy = JSON.parse(
      serializeOperationLogPayload(createPayload()),
    ) as Record<string, unknown>;
    delete legacy["deliveryKey"];

    const restored = deserializeOperationLogPayload(JSON.stringify(legacy));

    expect(restored.deliveryKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(restored.username).toBe("admin");
  });
});

describe("FileOperationLogSpool", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "operation-log-spool-"));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("append 应原子落盘且权限为仅属主可读写，list 按时间顺序返回", async () => {
    const spool = new FileOperationLogSpool(dir);
    const first = createPayload({ username: "first" });
    const second = createPayload({ username: "second", operationTime: new Date("2026-02-01T00:00:00.000Z") });

    const firstId = await spool.append(first);
    const secondId = await spool.append(second);

    expect(firstId).toMatch(/^\d{16}-\d{8}-\d+-[0-9a-f-]+\.json$/);
    expect(secondId > firstId).toBe(true);
    const files = await readdir(dir);
    expect(files.sort()).toEqual([firstId, secondId].sort());
    if (process.platform !== "win32") {
      const info = await stat(join(dir, firstId));
      expect(info.mode & 0o777).toBe(0o600);
    }

    const entries = await spool.list();
    expect(entries.map((entry) => entry.id)).toEqual([firstId, secondId]);
    // 上方已断言 list 返回两条记录
    expect(entries[0]!.data).toEqual(first);
    expect(entries[1]!.data).toEqual(second);

    await spool.remove(firstId);
    expect((await spool.list()).map((entry) => entry.id)).toEqual([secondId]);
    // 重复删除应幂等
    await expect(spool.remove(firstId)).resolves.toBeUndefined();
  });

  it("list 在目录不存在时返回空数组", async () => {
    const spool = new FileOperationLogSpool(join(dir, "not-created"));
    await expect(spool.list()).resolves.toEqual([]);
  });

  it("损坏文件应改名隔离并保留现场，不阻塞其他记录", async () => {
    const spool = new FileOperationLogSpool(dir);
    const goodId = await spool.append(createPayload({ username: "good" }));
    await writeFile(join(dir, "0000000000000001-1-corrupt.json"), "{broken", "utf8");
    await writeFile(join(dir, ".0000000000000002-1-tmp.json.tmp"), "partial", "utf8");

    const entries = await spool.list();

    expect(entries.map((entry) => entry.id)).toEqual([goodId]);
    const files = await readdir(dir);
    expect(files).toContain("0000000000000001-1-corrupt.json.corrupt");
    expect(files).not.toContain("0000000000000001-1-corrupt.json");
    expect(files.some((name) => name.endsWith(".tmp"))).toBe(false);
  });

  it("损坏的未完成临时文件对应内容不应被当作有效记录", async () => {
    const spool = new FileOperationLogSpool(dir);
    await writeFile(join(dir, ".123-1-abc.json.tmp"), serializeOperationLogPayload(createPayload()), {
      encoding: "utf8",
      mode: 0o600,
    });

    await expect(spool.list()).resolves.toEqual([]);
    await expect(readFile(join(dir, ".123-1-abc.json.tmp"), "utf8")).rejects.toThrow();
  });

  it("remove 应拒绝路径穿越与非 spool 文件名", async () => {
    const spool = new FileOperationLogSpool(dir);
    for (const id of ["../escape.json", "foo/bar.json", "plain.txt", ".hidden.json", ""]) {
      await expect(spool.remove(id)).rejects.toThrow();
    }
  });
});

describe("createOperationLogSpoolFromEnv", () => {
  it("测试环境未显式配置时不启用 spool", () => {
    expect(createOperationLogSpoolFromEnv({ NODE_ENV: "test" })).toBeUndefined();
  });

  it("显式配置目录时即使在测试环境也启用", () => {
    const spool = createOperationLogSpoolFromEnv({ NODE_ENV: "test", OPERATION_LOG_SPOOL_DIR: "/tmp/custom-spool" });
    expect(spool).toBeInstanceOf(FileOperationLogSpool);
  });

  it("生产环境未配置时启用默认目录", () => {
    const spool = createOperationLogSpoolFromEnv({ NODE_ENV: "production" });
    expect(spool).toBeInstanceOf(FileOperationLogSpool);
  });

  it("显式 off/false/disabled 可关闭 spool", () => {
    for (const value of ["off", "false", "disabled", " OFF "]) {
      expect(createOperationLogSpoolFromEnv({ NODE_ENV: "production", OPERATION_LOG_SPOOL_DIR: value })).toBeUndefined();
    }
  });
});

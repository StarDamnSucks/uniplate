/**
 * @file 集成测试连接文件隔离单测
 *
 * 覆盖 globalSetup 与 worker 之间传递连接信息的临时文件：
 * 并发运行多个集成测试进程时，每次 setup 必须使用独立路径，
 * teardown 只能清理自己创建的文件，避免覆盖或误删其它进程的连接信息。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setup } from "./integration/helpers/testcontainers-setup";

/** Vitest globalSetup 通过 project.provide 暴露给 worker 的键 */
const CONNECTION_FILE_CONTEXT_KEY = "uniplateTestcontainersConnectionFile";

const createdFiles: string[] = [];

/**
 * 创建只记录 provide 调用的 globalSetup 上下文替身。
 */
function createSetupContext(): {
  provided: Record<string, string | undefined>;
  project: Parameters<typeof setup>[0];
} {
  const provided: Record<string, string | undefined> = {};
  const project = {
    provide: (key: string, value: string) => {
      provided[key] = value;
    },
  } as unknown as Parameters<typeof setup>[0];
  return { provided, project };
}

/**
 * 读取 setup 注入的连接文件路径，缺失时直接让测试失败。
 */
function requireProvidedFile(context: {
  provided: Record<string, string | undefined>;
}): string {
  const file = context.provided[CONNECTION_FILE_CONTEXT_KEY];
  if (!file) {
    throw new Error("globalSetup 未通过 project.provide 提供连接文件路径");
  }
  return file;
}

afterEach(() => {
  vi.unstubAllEnvs();
  delete process.env["INTEGRATION_TEST"];
  for (const file of createdFiles.splice(0)) {
    fs.rmSync(file, { force: true });
  }
});

describe("Testcontainers 连接文件隔离", () => {
  it("并发 setup 各自写入独立文件，teardown 只删除自己的文件", async () => {
    vi.stubEnv("INTEGRATION_USE_SERVICE", "1");
    vi.stubEnv("DATABASE_URL", "postgresql://user:pass@localhost:5432/first");
    vi.stubEnv("REDIS_URL", "redis://localhost:6379/1");

    const firstContext = createSetupContext();
    const teardownFirst = await setup(firstContext.project);
    const firstFile = requireProvidedFile(firstContext);
    createdFiles.push(firstFile);

    vi.stubEnv("DATABASE_URL", "postgresql://user:pass@localhost:5432/second");
    vi.stubEnv("REDIS_URL", "redis://localhost:6379/2");

    const secondContext = createSetupContext();
    const teardownSecond = await setup(secondContext.project);
    const secondFile = requireProvidedFile(secondContext);
    createdFiles.push(secondFile);

    expect(secondFile).not.toBe(firstFile);
    expect(path.dirname(firstFile)).toBe(os.tmpdir());
    expect(JSON.parse(fs.readFileSync(firstFile, "utf-8"))).toEqual({
      databaseUrl: "postgresql://user:pass@localhost:5432/first",
      redisUrl: "redis://localhost:6379/1",
    });
    expect(JSON.parse(fs.readFileSync(secondFile, "utf-8"))).toEqual({
      databaseUrl: "postgresql://user:pass@localhost:5432/second",
      redisUrl: "redis://localhost:6379/2",
    });

    await teardownFirst();
    expect(fs.existsSync(firstFile)).toBe(false);
    expect(fs.existsSync(secondFile)).toBe(true);

    await teardownSecond();
    expect(fs.existsSync(secondFile)).toBe(false);
  });
});

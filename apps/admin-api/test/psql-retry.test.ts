/**
 * @file psql 重试分类单测
 *
 * 覆盖集成测试迁移辅助函数：只有连接类错误允许重试，
 * SQL/迁移错误必须立即失败，避免重试掩盖真实问题。
 */

import { describe, expect, it } from "vitest";
import {
  execPsqlWithRetry,
  isRetryablePsqlError,
} from "./integration/helpers/psql-retry";

describe("isRetryablePsqlError", () => {
  it("连接被拒绝时允许重试", () => {
    expect(
      isRetryablePsqlError(
        'psql: error: connection to server at "localhost" (::1), port 5432 failed: Connection refused',
      ),
    ).toBe(true);
  });

  it("数据库正在启动时允许重试", () => {
    expect(
      isRetryablePsqlError("FATAL: the database system is starting up"),
    ).toBe(true);
  });

  it("SQL/迁移错误不重试", () => {
    expect(
      isRetryablePsqlError('ERROR: relation "sys_user" does not exist'),
    ).toBe(false);
    expect(
      isRetryablePsqlError('ERROR: syntax error at or near "ALTER"'),
    ).toBe(false);
  });
});

describe("execPsqlWithRetry", () => {
  it("连接类失败后重试并最终成功", async () => {
    const results = [
      { exitCode: 2, output: "connection refused" },
      { exitCode: 0, output: "" },
    ];
    const exec = () => Promise.resolve(results.shift()!);
    const sleeps: number[] = [];

    const result = await execPsqlWithRetry(exec, {
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.attempts).toBe(2);
    expect(sleeps).toEqual([1000]);
  });

  it("SQL 错误立即失败，不重试", async () => {
    let calls = 0;
    const exec = () => {
      calls += 1;
      return Promise.resolve({
        exitCode: 1,
        output: 'ERROR: relation "sys_user" does not exist',
      });
    };

    await expect(
      execPsqlWithRetry(exec, { sleep: () => Promise.resolve() }),
    ).rejects.toThrow(/sys_user/);
    expect(calls).toBe(1);
  });

  it("重试次数耗尽后抛出最后一次错误输出", async () => {
    let calls = 0;
    const exec = () => {
      calls += 1;
      return Promise.resolve({ exitCode: 2, output: "Connection refused" });
    };

    await expect(
      execPsqlWithRetry(exec, {
        maxAttempts: 3,
        sleep: () => Promise.resolve(),
      }),
    ).rejects.toThrow(/Connection refused/);
    expect(calls).toBe(3);
  });
});

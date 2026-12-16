/**
 * @file 操作日志构建器单元测试
 *
 * 重点验证超长请求/响应/URL 的截断逻辑，避免单条日志撑爆数据库。
 */

import { describe, expect, it } from "vitest";
import { buildOperationLogData } from "../operation-log-builder";

const base = {
  method: "POST",
  url: "/sys-users",
  body: {},
  startTime: Date.now(),
  businessType: 1,
  module: "用户管理",
  status: 1,
  className: "SysUserController",
  handlerName: "create",
};

describe("buildOperationLogData", () => {
  it("错误日志应只保留 name/message，不写入堆栈", () => {
    const log = buildOperationLogData({
      ...base,
      error: new Error("z".repeat(10_000)),
    });

    expect(log.errorStack).toContain("Error:");
    expect(log.errorStack).not.toContain("\n");
    expect(log.errorStack).not.toContain("at ");
    expect(log.errorStack!.length).toBeLessThanOrEqual(4000);
  });

  it("超长 URL 应截断到数据库列长度", () => {
    const log = buildOperationLogData({
      ...base,
      url: `/${"a".repeat(1000)}`,
    });

    expect(log.requestUrl!.length).toBeLessThanOrEqual(512);
  });

  it("URL 查询串中的敏感参数应打码，其余参数保持原样", () => {
    const log = buildOperationLogData({
      ...base,
      url: "/auth/login?username=admin&password=p%40ss&csrf_token=abc&page=2",
    });

    expect(log.requestUrl).toBe(
      "/auth/login?username=admin&password=***&csrf_token=***&page=2",
    );
  });

  it("URL 查询串中的敏感键名应解码后再匹配", () => {
    const log = buildOperationLogData({
      ...base,
      url: "/auth/login?pass%77ord=secret&email=a%40b.com",
    });

    expect(log.requestUrl).toBe(
      "/auth/login?pass%77ord=***&email=a%40b.com",
    );
  });

  it("用户名应保留完整的 64 字符，不再截断到 32", () => {
    const log = buildOperationLogData({
      ...base,
      user: { id: "1", username: "u".repeat(64), deptId: undefined },
    });

    expect(log.username).toHaveLength(64);
  });

  it("无响应数据时结果应为空串", () => {
    const log = buildOperationLogData({ ...base, data: undefined });

    expect(log.operationResult).toBe("");
  });

  it("常规内容应保持完整", () => {
    const log = buildOperationLogData({
      ...base,
      body: { username: "admin" },
      data: { userId: "1" },
    });

    expect(log.operationParam).toContain("admin");
    expect(log.operationResult).toContain("1");
    expect(log.errorStack).toBe("");
  });
});

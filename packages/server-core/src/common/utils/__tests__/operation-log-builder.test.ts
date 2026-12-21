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

  it("错误信息落库前应脱敏表名、源码路径与敏感键值", () => {
    const log = buildOperationLogData({
      ...base,
      error: new Error(
        "Invalid `prisma.sysUser.create()` invocation in /app/src/user.service.ts:12 " +
          "password=secret123 token: abc.def",
      ),
    });

    expect(log.errorStack).toContain("Error:");
    expect(log.errorStack).toContain("<identifier>");
    expect(log.errorStack).toContain("<path>");
    expect(log.errorStack).toContain("password=***");
    expect(log.errorStack).toContain("token=***");
    expect(log.errorStack).not.toContain("sysUser");
    expect(log.errorStack).not.toContain("/app/src");
    expect(log.errorStack).not.toContain("secret123");
    expect(log.errorStack).not.toContain("abc.def");
  });

  it("非 Error 异常落库前也应脱敏且保持单行", () => {
    const log = buildOperationLogData({
      ...base,
      error: {
        detail: "connect /var/lib/postgresql/data failed\npassword=secret123",
      },
    });

    expect(log.errorStack).not.toContain("/var/lib");
    expect(log.errorStack).not.toContain("secret123");
    expect(log.errorStack).not.toContain("\n");
    expect(log.errorStack).toContain("<path>");
    expect(log.errorStack).toContain("password=***");
  });

  it("超长错误信息脱敏后仍应截断到最大长度", () => {
    const log = buildOperationLogData({
      ...base,
      error: new Error(
        `${"z".repeat(10_000)} /app/src/user.ts password=secret123`,
      ),
    });

    expect(log.errorStack!.length).toBeLessThanOrEqual(4000);
    expect(log.errorStack).not.toContain("secret123");
  });

  it("超长 URL 应截断到数据库列长度", () => {
    const log = buildOperationLogData({
      ...base,
      url: `/${"a".repeat(1000)}`,
    });

    expect(log.requestUrl!.length).toBeLessThanOrEqual(512);
  });

  it("URL 查询串中的敏感参数应打码，其余参数也只保留参数名", () => {
    const log = buildOperationLogData({
      ...base,
      url: "/auth/login?username=admin&password=p%40ss&csrf_token=abc&page=2",
    });

    expect(log.requestUrl).toBe(
      "/auth/login?username=***&password=***&csrf_token=***&page=***",
    );
  });

  it("URL 查询串中的编码键名应保持原样，参数值应打码", () => {
    const log = buildOperationLogData({
      ...base,
      url: "/auth/login?pass%77ord=secret&email=a%40b.com",
    });

    expect(log.requestUrl).toBe("/auth/login?pass%77ord=***&email=***");
  });

  it("URL 查询串中的 PII 参数值不得以明文落库", () => {
    const log = buildOperationLogData({
      ...base,
      url:
        "/sys-users?email=alice%40example.com&phone=13800138000" +
        "&mobile=13900139000&idCard=110101199001011234" +
        "&username=alice&page=2",
    });

    expect(log.requestUrl).toBe(
      "/sys-users?email=***&phone=***&mobile=***&idCard=***&username=***&page=***",
    );
    expect(log.requestUrl).not.toContain("alice");
    expect(log.requestUrl).not.toContain("13800138000");
    expect(log.requestUrl).not.toContain("13900139000");
    expect(log.requestUrl).not.toContain("110101199001011234");
  });

  it("URL 查询串中重复参数、多等号值与无值参数应正确处理", () => {
    const log = buildOperationLogData({
      ...base,
      url:
        "/search?q=email%3Dalice%40example.com&tag=a&tag=b&flag" +
        "&token=x=y&next=/a?email=z&empty=",
    });

    expect(log.requestUrl).toBe(
      "/search?q=***&tag=***&tag=***&flag&token=***&next=***&empty=***",
    );
    expect(log.requestUrl).not.toContain("alice");
  });

  it("超长 URL 应先打码查询串再截断，截断后不得泄露 PII", () => {
    const log = buildOperationLogData({
      ...base,
      url:
        `/sys-users?filter=${"a".repeat(400)}` +
        "&email=alice%40example.com&phone=13800138000",
    });

    expect(log.requestUrl!.length).toBeLessThanOrEqual(512);
    expect(log.requestUrl).toContain("&email=***");
    expect(log.requestUrl).not.toContain("alice");
    expect(log.requestUrl).not.toContain("13800138000");
  });

  it("无查询串的 URL 应保持原样", () => {
    for (const url of ["/sys-users", "/sys-users?"]) {
      const log = buildOperationLogData({ ...base, url });

      expect(log.requestUrl).toBe(url);
    }
  });

  it("用户名应保留完整的 64 字符，不再截断到 32", () => {
    const log = buildOperationLogData({
      ...base,
      user: { id: "1", username: "u".repeat(64) },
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

  it("数字与数组形式的手机号/邮箱不得以明文写入操作日志", () => {
    const log = buildOperationLogData({
      ...base,
      body: {
        phoneNumber: 13800138000,
        mobile: 13900139000,
        tel: "13700137000",
        emails: ["alice@example.com", "bob@example.com"],
      },
      data: {
        phone: 13800138000,
        emails: ["carol@example.com"],
      },
    });

    expect(log.operationParam).toBe(
      JSON.stringify({
        phoneNumber: "138****8000",
        mobile: "139****9000",
        tel: "137****7000",
        emails: ["a****@example.com", "b****@example.com"],
      }),
    );
    expect(log.operationResult).toBe(
      JSON.stringify({
        phone: "138****8000",
        emails: ["c****@example.com"],
      }),
    );
    for (const payload of [log.operationParam, log.operationResult]) {
      expect(payload).not.toContain("13800138000");
      expect(payload).not.toContain("alice@example.com");
      expect(payload).not.toContain("carol@example.com");
    }
  });

  it("应携带调用方指定的投递幂等键", () => {
    const log = buildOperationLogData({
      ...base,
      deliveryKey: "fixed-delivery-key",
    });

    expect(log.deliveryKey).toBe("fixed-delivery-key");
  });

  it("未指定投递幂等键时为每条日志生成不同的 UUID", () => {
    const first = buildOperationLogData(base);
    const second = buildOperationLogData(base);
    const uuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

    expect(first.deliveryKey).toMatch(uuid);
    expect(second.deliveryKey).toMatch(uuid);
    expect(first.deliveryKey).not.toBe(second.deliveryKey);
  });
});

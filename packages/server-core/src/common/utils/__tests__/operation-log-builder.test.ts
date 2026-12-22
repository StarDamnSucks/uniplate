/**
 * @file 操作日志构建器单元测试
 *
 * 重点验证超长请求/响应/URL 的截断逻辑，避免单条日志撑爆数据库。
 */

import { describe, expect, it } from "vitest";
import { buildOperationLogData } from "../operation-log-builder";
import { maskSensitiveFields, safeStringify } from "../mask-sensitive-field";

/**
 * 旧链路：全量脱敏后再全量序列化、最后截断
 *
 * 用于对照大 payload 下新链路的落库前缀是否与既有格式一致。
 */
function legacyPayload(value: unknown): string {
  return safeStringify(maskSensitiveFields(value));
}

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

describe("buildOperationLogData 大 payload 裁剪", () => {
  it("1MB 长字符串请求体应在裁剪后仍与旧链路前缀一致", () => {
    const body = {
      username: "admin",
      file: "A".repeat(1024 * 1024),
      tail: "tail",
    };
    const log = buildOperationLogData({ ...base, body });

    expect(log.operationParam).toBe(legacyPayload(body));
    expect(log.operationParam.length).toBe(2000);
    expect(log.operationParam.endsWith("...")).toBe(true);
    expect(
      log.operationParam.startsWith('{"username":"admin","file":"AAA'),
    ).toBe(true);
  });

  it("1MB 长数组响应体应在裁剪后仍与旧链路前缀一致", () => {
    const data = {
      rows: Array.from({ length: 50_000 }, (_, index) => ({
        id: String(index),
        name: `用户${index}`,
      })),
      total: 50_000,
    };
    const log = buildOperationLogData({ ...base, data });

    expect(log.operationResult).toBe(legacyPayload(data));
    expect(log.operationResult.length).toBe(2000);
    expect(log.operationResult.endsWith("...")).toBe(true);
  });

  it("大数组的遍历次数应受字符预算约束，不得扫描全部元素", () => {
    const length = 200_000;
    const target = new Array<string>(length).fill("x");
    let indexReads = 0;
    const proxy = new Proxy(target, {
      get(source, property, receiver) {
        if (typeof property === "string" && /^\d+$/.test(property)) {
          indexReads += 1;
        }
        return Reflect.get(source, property, receiver);
      },
    });
    const log = buildOperationLogData({ ...base, body: { items: proxy } });

    expect(indexReads).toBeLessThan(10_000);
    expect(log.operationParam.length).toBe(2000);
    expect(log.operationParam).toContain('"items":["x');
  });

  it("超长敏感字段应先整体脱敏，而不是截断出半个敏感值", () => {
    const secret = "s".repeat(1024 * 1024);
    const body = { password: secret, profile: { token: secret } };
    const log = buildOperationLogData({ ...base, body });

    expect(log.operationParam).toBe(legacyPayload(body));
    expect(log.operationParam).toBe(
      '{"password":"***","profile":{"token":"***"}}',
    );
    expect(log.operationParam).not.toContain("ssss");
  });

  it("超长部分脱敏字段应先脱敏再截断，并与旧链路前缀一致", () => {
    const email = `${"a".repeat(512 * 1024)}@${"b".repeat(512 * 1024)}`;
    const emailBody = { email };
    const emailLog = buildOperationLogData({ ...base, body: emailBody });

    expect(emailLog.operationParam).toBe(legacyPayload(emailBody));
    expect(emailLog.operationParam).toContain('"email":"a****@bbb');

    const phoneBody = { phone: "13800138000".repeat(64 * 1024) };
    const phoneLog = buildOperationLogData({ ...base, body: phoneBody });

    expect(phoneLog.operationParam).toBe(legacyPayload(phoneBody));
    expect(phoneLog.operationParam).toBe('{"phone":"138****8000"}');
  });

  it("预算耗尽后的敏感字段应直接省略，不得以未脱敏内容补充输出", () => {
    const body = {
      notes: "n".repeat(32 * 1024),
      password: "must-not-leak",
      email: "alice@example.com",
    };
    const log = buildOperationLogData({ ...base, body });

    expect(log.operationParam).toBe(legacyPayload(body));
    expect(log.operationParam).not.toContain("must-not-leak");
    expect(log.operationParam).not.toContain("alice");
  });

  it("对象中被 JSON 省略的 undefined 字段不应消耗预算", () => {
    const body: Record<string, unknown> = Object.fromEntries(
      Array.from({ length: 5000 }, (_, index) => [`empty${index}`, undefined]),
    );
    body["real"] = "kept";
    const log = buildOperationLogData({ ...base, body });

    expect(log.operationParam).toBe(legacyPayload(body));
    expect(log.operationParam).toBe('{"real":"kept"}');
  });

  it("小 payload 的落库内容应与旧链路逐字节一致", () => {
    const circular: Record<string, unknown> = { name: "循环" };
    circular["self"] = circular;
    const cases: Array<{
      body?: Record<string, unknown>;
      data?: unknown;
    }> = [
      {
        body: {
          username: "admin",
          password: "secret",
          phoneNumber: 13800138000,
          nested: {
            emails: ["alice@example.com", "bob@example.com"],
            accessToken: "token",
          },
          tags: ["x", "y"],
          count: 0,
          active: true,
          empty: null,
          missing: undefined,
        },
        data: { id: "1", createdAt: new Date(0), list: [new Date(0)] },
      },
      {
        body: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } },
        data: circular,
      },
      {
        body: { id: 123n, phone: 13800138000, fn: () => 1 },
        data: ["plain string", 42, null],
      },
      {
        body: { nested: [{ password: "p" }, { email: "x@y.com" }] },
        data: "plain string",
      },
    ];

    for (const item of cases) {
      const log = buildOperationLogData({ ...base, ...item });

      expect(log.operationParam).toBe(legacyPayload(item.body ?? {}));
      expect(log.operationResult).toBe(legacyPayload(item.data));
    }
  });

  it("1MB 请求体与响应体同时存在时落库文本都不超过 2000 字符", () => {
    const log = buildOperationLogData({
      ...base,
      body: { blob: "x".repeat(1024 * 1024) },
      data: { rows: ["y".repeat(1024 * 1024)] },
    });

    expect(log.operationParam.length).toBeLessThanOrEqual(2000);
    expect(log.operationResult.length).toBeLessThanOrEqual(2000);
  });
});

/**
 * @file 敏感字段脱敏测试
 */
import { describe, expect, it } from "vitest";
import {
  maskSensitiveFields,
  maskSensitiveFieldsWithinBudget,
} from "../mask-sensitive-field";

describe("maskSensitiveFields", () => {
  it("驼峰敏感字段应被完全脱敏", () => {
    expect(
      maskSensitiveFields({
        refreshTokenHash: "hash",
        accessToken: "token",
        csrfToken: "csrf",
        apiKey: "key",
      }),
    ).toEqual({
      refreshTokenHash: "***",
      accessToken: "***",
      csrfToken: "***",
      apiKey: "***",
    });
  });

  it("凭据、Cookie 与第三方身份标识应被完全脱敏", () => {
    expect(
      maskSensitiveFields({
        cookie: "session=abc",
        setCookie: "session=abc",
        openid: "o-123",
        unionId: "u-123",
        passwd: "p",
        pwd: "p",
        privateKey: "key",
        "x-api-key": "key",
      }),
    ).toEqual({
      cookie: "***",
      setCookie: "***",
      openid: "***",
      unionId: "***",
      passwd: "***",
      pwd: "***",
      privateKey: "***",
      "x-api-key": "***",
    });
  });

  it("部分脱敏白名单的每个键名都应命中（含 camelCase）", () => {
    // 白名单键与入参大小写不一致时曾静默失效：表里的 idCard/bankCardNo 永远匹配不上。
    expect(
      maskSensitiveFields({
        phone: "13800138000",
        phoneNumber: "13800138000",
        email: "alice@example.com",
        idCard: "110101199001011234",
        idNumber: "X1234567890",
        bankCard: "6222021234567890123",
        bankCardNo: "6222021234567890123",
      }),
    ).toEqual({
      phone: "138****8000",
      phoneNumber: "138****8000",
      email: "a****@example.com",
      idCard: "1101****1234",
      idNumber: "X123****7890",
      bankCard: "6222****0123",
      bankCardNo: "6222****0123",
    });
  });

  it("数字类型的手机号字段应先转为字符串再部分脱敏", () => {
    expect(
      maskSensitiveFields({
        phone: 13800138000,
        phoneNumber: 13800138000,
        mobile: 13900139000,
        tel: 13700137000,
      }),
    ).toEqual({
      phone: "138****8000",
      phoneNumber: "138****8000",
      mobile: "139****9000",
      tel: "137****7000",
    });
  });

  it("数组形式的部分脱敏字段应逐元素脱敏（含数字与嵌套数组）", () => {
    expect(
      maskSensitiveFields({
        emails: ["alice@example.com", "bob@example.com"],
        phones: [13800138000, "13900139000"],
        contactTels: [["13700137000"], null],
      }),
    ).toEqual({
      emails: ["a****@example.com", "b****@example.com"],
      phones: ["138****8000", "139****9000"],
      contactTels: [["137****7000"], null],
    });
  });

  it("非敏感数组与普通数字字段应保持原值", () => {
    expect(
      maskSensitiveFields({
        tags: ["alice@example.com"],
        pageSize: 20,
      }),
    ).toEqual({
      tags: ["alice@example.com"],
      pageSize: 20,
    });
  });
});

describe("maskSensitiveFieldsWithinBudget", () => {
  it("未超预算时结果应与全量脱敏一致", () => {
    const payload = {
      username: "admin",
      password: "secret",
      phone: 13800138000,
      nested: {
        emails: ["alice@example.com", "bob@example.com"],
        tokens: ["a", "b"],
      },
      tags: ["x", "y"],
    };

    expect(maskSensitiveFieldsWithinBudget(payload, 10_000)).toEqual(
      maskSensitiveFields(payload),
    );
  });

  it("超长字符串应按预算裁剪，预算之外的对象字段应省略", () => {
    const masked = maskSensitiveFieldsWithinBudget(
      { notes: "x".repeat(100_000), tail: "should-be-omitted" },
      100,
    ) as Record<string, unknown>;

    expect(typeof masked["notes"]).toBe("string");
    expect((masked["notes"] as string).startsWith("xxx")).toBe(true);
    expect("tail" in masked).toBe(false);
    expect(JSON.stringify(masked).length).toBeLessThanOrEqual(120);
  });

  it("超长部分脱敏字段输出应受预算约束且保留脱敏结构", () => {
    const emailMasked = maskSensitiveFieldsWithinBudget(
      {
        email: `${"a".repeat(100_000)}@${"b".repeat(100_000)}`,
      },
      512,
    ) as { email: string };
    const phoneMasked = maskSensitiveFieldsWithinBudget(
      { phone: "13800138000".repeat(10_000) },
      512,
    ) as { phone: string };

    expect(emailMasked.email.length).toBeLessThanOrEqual(512);
    expect(emailMasked.email.startsWith("a****@bbb")).toBe(true);
    expect(phoneMasked.phone).toBe("138****8000");
  });

  it("超长数组只处理预算内的元素，敏感键仍逐个脱敏", () => {
    const emails = new Array<string>(100_000).fill("alice@example.com");
    const masked = maskSensitiveFieldsWithinBudget({ emails }, 512) as {
      emails: string[];
    };

    expect(masked.emails.length).toBeLessThan(100);
    expect(masked.emails[0]).toBe("a****@example.com");
    expect(JSON.stringify(masked).length).toBeLessThanOrEqual(600);
  });
});

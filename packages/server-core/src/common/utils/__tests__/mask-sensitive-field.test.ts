/**
 * @file 敏感字段脱敏测试
 */
import { describe, expect, it } from "vitest";
import { maskSensitiveFields } from "../mask-sensitive-field";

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
});

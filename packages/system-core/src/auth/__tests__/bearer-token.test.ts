/**
 * @file Bearer Token 提取测试
 *
 * 语义必须与 passport-jwt 的 fromAuthHeaderAsBearerToken 保持一致，
 * 否则会出现「认证通过但登出时无法加入黑名单」的不一致。
 */

import { extractBearerToken } from "../bearer-token";

describe("extractBearerToken", () => {
  it("提取标准 Bearer Token", () => {
    expect(
      extractBearerToken({ headers: { authorization: "Bearer abc.def" } }),
    ).toBe("abc.def");
  });

  it("scheme 大小写不敏感", () => {
    expect(
      extractBearerToken({ headers: { authorization: "bearer abc" } }),
    ).toBe("abc");
    expect(
      extractBearerToken({ headers: { authorization: "BEARER abc" } }),
    ).toBe("abc");
  });

  it("非 Bearer scheme 返回 null", () => {
    expect(
      extractBearerToken({ headers: { authorization: "Basic abc" } }),
    ).toBeNull();
  });

  it("只有 scheme 没有 token 时返回 null", () => {
    expect(
      extractBearerToken({ headers: { authorization: "Bearer" } }),
    ).toBeNull();
  });

  it("与 passport-jwt 一样只取前两段（多余内容忽略）", () => {
    expect(
      extractBearerToken({ headers: { authorization: "Bearer a b" } }),
    ).toBe("a");
    expect(
      extractBearerToken({ headers: { authorization: "  Bearer   abc  " } }),
    ).toBe("abc");
  });

  it("制表符等空白也算分隔符", () => {
    expect(
      extractBearerToken({ headers: { authorization: "Bearer\tabc" } }),
    ).toBe("abc");
  });

  it("缺少 Authorization 头或非字符串头返回 null", () => {
    expect(extractBearerToken({ headers: {} })).toBeNull();
    expect(
      extractBearerToken({
        headers: { authorization: ["Bearer first", "Bearer second"] },
      }),
    ).toBeNull();
  });

  it("超长非空白串应线性完成，不因多项式回溯阻塞事件循环", () => {
    const malicious = "!".repeat(50_000);
    const started = performance.now();
    expect(
      extractBearerToken({ headers: { authorization: malicious } }),
    ).toBeNull();
    expect(
      extractBearerToken({
        headers: { authorization: `Bearer ${malicious}` },
      }),
    ).toBe(malicious);

    // 旧正则对 5 万字符需要约 4 秒；线性扫描应在毫秒级完成
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("超长前导空白 + Bearer 仍能提取 token", () => {
    const token = "abc.def";
    expect(
      extractBearerToken({
        headers: { authorization: `${" ".repeat(50_000)}\tBearer \n ${token}` },
      }),
    ).toBe(token);
  });
});

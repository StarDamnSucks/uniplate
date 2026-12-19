/**
 * @file 敏感字段读取工具测试
 */

import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "@uniplate/contracts";
import { pickSensitiveFields, resolveSensitiveFields } from "../sensitive-fields";

describe("resolveSensitiveFields", () => {
  const allowed = ["email", "phoneNumber"];

  it("省略字段时返回全部允许字段", () => {
    expect(
      resolveSensitiveFields(undefined, allowed, ERROR_CODES.USER_BAD_REQUEST),
    ).toEqual(allowed);
  });

  it("指定字段时只返回该字段", () => {
    expect(
      resolveSensitiveFields("email", allowed, ERROR_CODES.USER_BAD_REQUEST),
    ).toEqual(["email"]);
  });

  it("白名单外字段抛出域内 400", () => {
    try {
      resolveSensitiveFields(
        "password",
        allowed,
        ERROR_CODES.USER_BAD_REQUEST,
      );
      expect.unreachable("应当抛出异常");
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toMatchObject({
        code: ERROR_CODES.USER_BAD_REQUEST,
      });
    }
  });
});

describe("pickSensitiveFields", () => {
  it("只挑出指定字段并归一为 string | null", () => {
    expect(
      pickSensitiveFields(
        { email: "a@b.com", phoneNumber: null, loginIp: "10.0.0.1", extra: 1 },
        ["email", "phoneNumber", "extra"],
      ),
    ).toEqual({ email: "a@b.com", phoneNumber: null, extra: null });
  });

  it("缺失字段按 null 返回", () => {
    expect(pickSensitiveFields({}, ["email"])).toEqual({ email: null });
  });
});

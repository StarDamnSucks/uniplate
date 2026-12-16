/**
 * @file 校验错误消息工具测试
 */
import type { ValidationError } from "class-validator";
import { describe, expect, it } from "vitest";
import { collectValidationMessages } from "../validation-errors";

/** 构造一个最小 ValidationError */
function error(
  property: string,
  constraints?: Record<string, string>,
  children?: ValidationError[],
): ValidationError {
  return { property, constraints, children } as ValidationError;
}

describe("collectValidationMessages", () => {
  it("应输出「字段: 消息」格式", () => {
    expect(
      collectValidationMessages([
        error("username", { isNotEmpty: "用户名不能为空" }),
      ]),
    ).toEqual(["username: 用户名不能为空"]);
  });

  it("同一字段多条约束应全部保留", () => {
    expect(
      collectValidationMessages([
        error("password", {
          minLength: "密码最少8位",
          matches: "密码必须包含字母和数字",
        }),
      ]),
    ).toEqual(["password: 密码最少8位", "password: 密码必须包含字母和数字"]);
  });

  it("嵌套子错误应带上完整路径", () => {
    expect(
      collectValidationMessages([
        error("auth", undefined, [
          error("username", { isNotEmpty: "用户名不能为空" }),
          error("profile", undefined, [
            error("email", { isEmail: "邮箱格式不正确" }),
          ]),
        ]),
      ]),
    ).toEqual([
      "auth.username: 用户名不能为空",
      "auth.profile.email: 邮箱格式不正确",
    ]);
  });

  it("数组索引应保留在路径中", () => {
    expect(
      collectValidationMessages([
        error("deptIds", undefined, [
          error("0", { isBigIntId: "部门ID必须为正整数字符串" }),
        ]),
      ]),
    ).toEqual(["deptIds.0: 部门ID必须为正整数字符串"]);
  });

  it("没有约束也没有子错误的节点应忽略", () => {
    expect(collectValidationMessages([error("empty")])).toEqual([]);
  });
});

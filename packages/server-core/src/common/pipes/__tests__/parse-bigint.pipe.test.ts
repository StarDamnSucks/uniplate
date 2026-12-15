/**
 * @file BigInt 路径参数管道测试
 */
import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { ParseBigIntPipe } from "../parse-bigint.pipe";

describe("ParseBigIntPipe", () => {
  const pipe = new ParseBigIntPipe();

  it("正整数应转换为 BigInt", () => {
    expect(pipe.transform("42")).toBe(BigInt(42));
  });

  it("负数应拒绝", () => {
    expect(() => pipe.transform("-1")).toThrow(BadRequestException);
  });

  it("零应拒绝", () => {
    expect(() => pipe.transform("0")).toThrow(BadRequestException);
  });

  it("非数字应拒绝", () => {
    expect(() => pipe.transform("abc")).toThrow(BadRequestException);
  });

  it("首尾空白应拒绝（与 IsBigIntId 保持一致）", () => {
    expect(() => pipe.transform(" 1 ")).toThrow(BadRequestException);
  });

  it("超出 int8 上限的 ID 应拒绝", () => {
    expect(() => pipe.transform("999999999999999999999999")).toThrow(
      BadRequestException,
    );
  });

  it("int8 上限应接受", () => {
    expect(pipe.transform("9223372036854775807")).toBe(
      BigInt("9223372036854775807"),
    );
  });
});

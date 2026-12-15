/**
 * @file BigInt ID 校验测试
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { IsBigIntId } from "../is-bigint-id";

class IdDto {
  @IsBigIntId({ message: "ID 非法" })
  id!: string;
}

class FilterDto {
  @IsBigIntId({ allowZero: true, message: "部门ID非法" })
  deptId?: string;
}

describe("IsBigIntId", () => {
  it("应接受 int8 上限内的正整数字符串", async () => {
    const dto = plainToInstance(IdDto, { id: "9223372036854775807" });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it("应拒绝超过 int8 上限、0、前导零、空白和非数字字符串", async () => {
    for (const id of ["9223372036854775808", "0", "007", "abc", "-1", " 1 "]) {
      const dto = plainToInstance(IdDto, { id });
      const errors = await validate(dto);
      expect(errors).toHaveLength(1);
    }
  });

  it("allowZero 应允许 0，但仍拒绝超限值", async () => {
    await expect(
      validate(plainToInstance(FilterDto, { deptId: "0" })),
    ).resolves.toHaveLength(0);
    await expect(
      validate(plainToInstance(FilterDto, { deptId: "9223372036854775808" })),
    ).resolves.toHaveLength(1);
  });
});

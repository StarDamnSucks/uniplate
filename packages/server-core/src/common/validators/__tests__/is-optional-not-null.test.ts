/**
 * @file IsOptionalNotNull 校验测试
 */
import { IsArray, IsInt, validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { IsOptionalNotNull } from "../is-optional-not-null";

class SampleDto {
  @IsOptionalNotNull()
  @IsInt()
  count?: number;

  @IsOptionalNotNull()
  @IsArray()
  ids?: string[];
}

describe("IsOptionalNotNull", () => {
  it("省略字段（undefined）时跳过校验", async () => {
    await expect(validate(new SampleDto())).resolves.toHaveLength(0);
  });

  it("显式 null 不再视为“未传”，应交给后续校验器拒绝", async () => {
    const errors = await validate(
      Object.assign(new SampleDto(), { count: null, ids: null }),
    );
    expect(errors.map((error) => error.property).sort()).toEqual([
      "count",
      "ids",
    ]);
  });

  it("合法值（含 0 与空数组）仍通过", async () => {
    const dto = Object.assign(new SampleDto(), { count: 0, ids: [] });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });
});

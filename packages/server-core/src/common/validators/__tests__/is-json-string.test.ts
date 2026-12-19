/**
 * @file JSON 字符串校验测试
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { IsJsonString } from "../is-json-string";

class MetaDto {
  @IsJsonString({ message: "元信息必须为合法的 JSON 字符串" })
  metaInfo!: string;
}

describe("IsJsonString", () => {
  it("合法 JSON 字符串应通过", async () => {
    const dto = plainToInstance(MetaDto, { metaInfo: '{"hidden":true}' });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it("非法 JSON 应失败", async () => {
    const dto = plainToInstance(MetaDto, { metaInfo: "not-json" });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.constraints?.["isJsonString"]).toBe(
      "元信息必须为合法的 JSON 字符串",
    );
  });

  it("空字符串应失败", async () => {
    const dto = plainToInstance(MetaDto, { metaInfo: "" });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
  });
});

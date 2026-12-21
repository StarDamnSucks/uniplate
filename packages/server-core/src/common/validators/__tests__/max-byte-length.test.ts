/**
 * @file 字节长度校验测试
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { describe, expect, it } from "vitest";
import { MaxByteLength } from "../max-byte-length";

class PasswordDto {
  @MaxByteLength(72, { message: "密码不能超过72字节" })
  password!: string;
}

describe("MaxByteLength", () => {
  it("ASCII 72 字节应通过", async () => {
    const dto = plainToInstance(PasswordDto, { password: "a".repeat(72) });
    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it("中文超过 72 字节应失败", async () => {
    const dto = plainToInstance(PasswordDto, { password: "密码".repeat(13) });
    const errors = await validate(dto);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.constraints?.["maxByteLength"]).toContain("72");
  });
});

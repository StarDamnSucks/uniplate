/**
 * @file 修改密码 DTO 校验测试
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ChangePasswordDto } from "../dto/change-password.dto";

describe("ChangePasswordDto", () => {
  it("新密码超过 72 字节时应拒绝，避免 bcrypt 静默截断", async () => {
    const dto = plainToInstance(ChangePasswordDto, {
      oldPassword: "Oldpass123",
      newPassword: `${"密".repeat(25)}a1`,
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "newPassword")).toBe(true);
  });

  it("新密码为扩充后的常见弱口令时应拒绝", async () => {
    const dto = plainToInstance(ChangePasswordDto, {
      oldPassword: "Oldpass123",
      newPassword: "qwerty123!",
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "newPassword")).toBe(true);
  });
});

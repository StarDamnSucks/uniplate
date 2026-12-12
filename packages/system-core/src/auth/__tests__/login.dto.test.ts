/**
 * @file 登录 DTO 校验测试
 *
 * 回归：用户名未 trim 时，从密码管理器/聊天窗口粘贴的尾随空格会让
 * citext 查询（只忽略大小写）落空，用户得到「用户名或密码错误」。
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { LoginDto } from "../dto/login.dto";

describe("LoginDto", () => {
  it("用户名首尾空白应被去除", async () => {
    const dto = plainToInstance(LoginDto, {
      username: "  admin  ",
      password: "password123",
    });

    await validate(dto);

    expect(dto.username).toBe("admin");
  });

  it("密码不应被 trim（首尾空格属于密码本身）", async () => {
    const dto = plainToInstance(LoginDto, {
      username: "admin",
      password: " pass 123 ",
    });

    await validate(dto);

    expect(dto.password).toBe(" pass 123 ");
  });
});

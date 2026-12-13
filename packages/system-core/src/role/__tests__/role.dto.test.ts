/**
 * @file 角色 DTO 校验测试
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreateRoleDto } from "../dto/create-role.dto";

describe("CreateRoleDto", () => {
  it("roleSort 超过数据库 Int 上限时应拒绝", async () => {
    const dto = plainToInstance(CreateRoleDto, {
      roleName: "角色",
      roleKey: "role",
      roleSort: 2_147_483_648,
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "roleSort")).toBe(true);
  });
});

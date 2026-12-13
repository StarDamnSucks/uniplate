/**
 * @file 部门 DTO 校验测试
 *
 * 回归：部门电话曾强制 `^1[3-9]\d{9}$`，历史库里的座机/分机号会让
 * 「编辑任意字段 → 保存」整表单 400，且错误落在用户没碰的字段上。
 * 与用户 DTO 保持一致后，只限制长度，格式由使用方自行约定。
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreateDeptDto } from "../dto/create-dept.dto";
import { UpdateDeptDto } from "../dto/update-dept.dto";

const BASE = { deptName: "技术部", parentId: "1" };

describe("部门 DTO 电话校验", () => {
  it("历史座机/分机号不应阻塞部门保存", async () => {
    const dto = plainToInstance(CreateDeptDto, {
      ...BASE,
      phone: "021-88886666-1234",
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });

  it("更新时同样接受历史座机号", async () => {
    const dto = plainToInstance(UpdateDeptDto, {
      phone: "021-88886666",
    });

    const errors = await validate(dto);

    expect(errors).toHaveLength(0);
  });

  it("超过 18 个字符仍应拒绝", async () => {
    const dto = plainToInstance(CreateDeptDto, {
      ...BASE,
      phone: "1".repeat(19),
    });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "phone")).toBe(true);
  });
});

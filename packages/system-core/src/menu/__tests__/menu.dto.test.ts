/**
 * @file 菜单 DTO 校验测试
 *
 * 回归：菜单 parentId 曾用 `@Transform(String(value))` 把 JSON number 静默转成字符串，
 * 与部门 DTO 直接拒绝 number 的行为不一致；orderNum 也缺少非负校验。
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreateMenuDto } from "../dto/create-menu.dto";
import { UpdateMenuDto } from "../dto/update-menu.dto";

describe("菜单 DTO parentId", () => {
  it.each([
    ["CreateMenuDto", CreateMenuDto, { menuName: "系统管理" }],
    ["UpdateMenuDto", UpdateMenuDto, {}],
  ])("%s 应拒绝 number 类型的 parentId", async (_name, cls, base) => {
    const dto = plainToInstance(cls, { ...base, parentId: 1 });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "parentId")).toBe(true);
  });

  it.each([
    ["CreateMenuDto", CreateMenuDto, { menuName: "系统管理" }],
    ["UpdateMenuDto", UpdateMenuDto, {}],
  ])("%s 应接受字符串 parentId（含哨兵 0）", async (_name, cls, base) => {
    for (const parentId of ["0", "1"]) {
      const dto = plainToInstance(cls, { ...base, parentId });
      await expect(validate(dto)).resolves.toHaveLength(0);
    }
  });

  it.each([
    ["CreateMenuDto", CreateMenuDto, { menuName: "系统管理" }],
    ["UpdateMenuDto", UpdateMenuDto, {}],
  ])("%s 显式 null 应返回校验错误而不是落到服务层", async (_name, cls, base) => {
    const dto = plainToInstance(cls, { ...base, parentId: null });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "parentId")).toBe(true);
  });
});

describe("菜单 DTO orderNum", () => {
  it.each([
    ["CreateMenuDto", CreateMenuDto, { menuName: "系统管理" }],
    ["UpdateMenuDto", UpdateMenuDto, {}],
  ])("%s 应拒绝负数排序号", async (_name, cls, base) => {
    const dto = plainToInstance(cls, { ...base, orderNum: -1 });

    const errors = await validate(dto);

    expect(errors.some((error) => error.property === "orderNum")).toBe(true);
  });

  it("应接受 0 与 int4 上限", async () => {
    for (const orderNum of [0, 2_147_483_647]) {
      const dto = plainToInstance(CreateMenuDto, { menuName: "系统管理", orderNum });
      await expect(validate(dto)).resolves.toHaveLength(0);
    }
  });
});

/**
 * @file DTO trim 与非空校验测试
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreateUserDto } from "../user/dto/create-user.dto";
import { UpdateUserDto } from "../user/dto/update-user.dto";
import { CreateRoleDto } from "../role/dto/create-role.dto";
import { UpdateRoleDto } from "../role/dto/update-role.dto";
import { CreateDeptDto } from "../dept/dto/create-dept.dto";
import { UpdateDeptDto } from "../dept/dto/update-dept.dto";
import { CreateMenuDto } from "../menu/dto/create-menu.dto";
import { UpdateMenuDto } from "../menu/dto/update-menu.dto";

type TrimCase = {
  name: string;
  cls: new () => object;
  payload: Record<string, unknown>;
  field: string;
  expected: string;
};

const cases: TrimCase[] = [
  {
    name: "CreateUserDto.username",
    cls: CreateUserDto,
    payload: { username: "  admin  ", nickname: "管理员", password: "abc12345" },
    field: "username",
    expected: "admin",
  },
  {
    name: "CreateUserDto.nickname",
    cls: CreateUserDto,
    payload: { username: "admin", nickname: "  管理员  ", password: "abc12345" },
    field: "nickname",
    expected: "管理员",
  },
  {
    name: "UpdateUserDto.username",
    cls: UpdateUserDto,
    payload: { username: "  admin  " },
    field: "username",
    expected: "admin",
  },
  {
    name: "UpdateUserDto.nickname",
    cls: UpdateUserDto,
    payload: { nickname: "  管理员  " },
    field: "nickname",
    expected: "管理员",
  },
  {
    name: "CreateRoleDto.roleName",
    cls: CreateRoleDto,
    payload: { roleName: "  超级管理员  ", roleKey: "admin" },
    field: "roleName",
    expected: "超级管理员",
  },
  {
    name: "CreateRoleDto.roleKey",
    cls: CreateRoleDto,
    payload: { roleName: "管理员", roleKey: "  admin_role  " },
    field: "roleKey",
    expected: "admin_role",
  },
  {
    name: "UpdateRoleDto.roleName",
    cls: UpdateRoleDto,
    payload: { roleName: "  管理员  " },
    field: "roleName",
    expected: "管理员",
  },
  {
    name: "UpdateRoleDto.roleKey",
    cls: UpdateRoleDto,
    payload: { roleKey: "  admin_role  " },
    field: "roleKey",
    expected: "admin_role",
  },
  {
    name: "CreateDeptDto.deptName",
    cls: CreateDeptDto,
    payload: { deptName: "  研发部  " },
    field: "deptName",
    expected: "研发部",
  },
  {
    name: "UpdateDeptDto.deptName",
    cls: UpdateDeptDto,
    payload: { deptName: "  研发部  " },
    field: "deptName",
    expected: "研发部",
  },
  {
    name: "CreateMenuDto.menuName",
    cls: CreateMenuDto,
    payload: { menuName: "  用户管理  " },
    field: "menuName",
    expected: "用户管理",
  },
  {
    name: "UpdateMenuDto.menuName",
    cls: UpdateMenuDto,
    payload: { menuName: "  用户管理  " },
    field: "menuName",
    expected: "用户管理",
  },
];

describe.each(cases)("$name", ({ cls, payload, field, expected }) => {
  it("应 trim 首尾空白", async () => {
    const dto = plainToInstance(cls, payload) as Record<string, unknown>;
    await validate(dto);
    expect(dto[field]).toBe(expected);
  });

  it("空白串应校验失败", async () => {
    const dto = plainToInstance(cls, { ...payload, [field]: "   " });
    const errors = await validate(dto as object);
    expect(errors.some((error) => error.property === field)).toBe(true);
  });
});

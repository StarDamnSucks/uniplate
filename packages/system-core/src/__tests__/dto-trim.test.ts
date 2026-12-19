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
import { UnlockAccountDto } from "../auth/dto/unlock-account.dto";

type TrimCase = {
  name: string;
  cls: new () => object;
  payload: Record<string, unknown>;
  field: string;
  expected: string;
  /** 纯空白串是否应校验失败；可空自由文本（备注/负责人等）trim 后为空串是合法的 */
  blankFails?: boolean;
};

const cases: TrimCase[] = [
  {
    name: "CreateUserDto.username",
    cls: CreateUserDto,
    payload: { username: "  admin  ", nickname: "管理员", password: "ValidPass123" },
    field: "username",
    expected: "admin",
  },
  {
    name: "CreateUserDto.nickname",
    cls: CreateUserDto,
    payload: { username: "admin", nickname: "  管理员  ", password: "ValidPass123" },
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
  {
    name: "UnlockAccountDto.username",
    cls: UnlockAccountDto,
    payload: { username: "  admin  " },
    field: "username",
    expected: "admin",
  },
  {
    name: "CreateUserDto.email",
    cls: CreateUserDto,
    payload: {
      username: "admin",
      nickname: "管理员",
      password: "ValidPass123",
      email: "  admin@example.com  ",
    },
    field: "email",
    expected: "admin@example.com",
  },
  {
    name: "CreateUserDto.phoneNumber",
    cls: CreateUserDto,
    payload: {
      username: "admin",
      nickname: "管理员",
      password: "ValidPass123",
      phoneNumber: "  13800000000  ",
    },
    field: "phoneNumber",
    expected: "13800000000",
    blankFails: false,
  },
  {
    name: "UpdateUserDto.email",
    cls: UpdateUserDto,
    payload: { email: "  admin@example.com  " },
    field: "email",
    expected: "admin@example.com",
  },
  {
    name: "UpdateUserDto.phoneNumber",
    cls: UpdateUserDto,
    payload: { phoneNumber: "  13800000000  " },
    field: "phoneNumber",
    expected: "13800000000",
    blankFails: false,
  },
  {
    name: "CreateRoleDto.remark",
    cls: CreateRoleDto,
    payload: { roleName: "管理员", roleKey: "admin_role", remark: "  备注  " },
    field: "remark",
    expected: "备注",
    blankFails: false,
  },
  {
    name: "CreateMenuDto.permission",
    cls: CreateMenuDto,
    payload: { menuName: "菜单", permission: "  system:menu:add  " },
    field: "permission",
    expected: "system:menu:add",
  },
  {
    name: "CreateMenuDto.metaInfo",
    cls: CreateMenuDto,
    payload: { menuName: "菜单", metaInfo: '  {"hidden":true}  ' },
    field: "metaInfo",
    expected: '{"hidden":true}',
  },
  {
    name: "CreateDeptDto.leader",
    cls: CreateDeptDto,
    payload: { deptName: "研发部", leader: "  张三  " },
    field: "leader",
    expected: "张三",
    blankFails: false,
  },
  {
    name: "UpdateDeptDto.phone",
    cls: UpdateDeptDto,
    payload: { phone: "  021-12345678  " },
    field: "phone",
    expected: "021-12345678",
    blankFails: false,
  },
];

describe.each(cases)(
  "$name",
  ({ cls, payload, field, expected, blankFails = true }) => {
    it("应 trim 首尾空白", async () => {
      const dto = plainToInstance(cls, payload) as Record<string, unknown>;
      await validate(dto);
      expect(dto[field]).toBe(expected);
    });

    if (blankFails) {
      it("空白串应校验失败", async () => {
        const dto = plainToInstance(cls, { ...payload, [field]: "   " });
        const errors = await validate(dto as object);
        expect(errors.some((error) => error.property === field)).toBe(true);
      });
    }
  },
);

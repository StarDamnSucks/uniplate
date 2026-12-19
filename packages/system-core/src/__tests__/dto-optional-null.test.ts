/**
 * @file DTO 显式 null 校验测试
 *
 * @IsOptional() 会同时放过 null 与 undefined；非空字段必须只放过 undefined，
 * 否则 null 会绕过类型校验落到服务层（roleIds.map、写非空列等）变成 500。
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { CreateUserDto } from "../user/dto/create-user.dto";
import { UpdateUserDto } from "../user/dto/update-user.dto";
import { CreateRoleDto } from "../role/dto/create-role.dto";
import { UpdateRoleDto } from "../role/dto/update-role.dto";
import { CreateMenuDto } from "../menu/dto/create-menu.dto";
import { UpdateMenuDto } from "../menu/dto/update-menu.dto";
import { CreateDeptDto } from "../dept/dto/create-dept.dto";
import { UpdateDeptDto } from "../dept/dto/update-dept.dto";

type NullCase = {
  name: string;
  cls: new () => object;
  payload: Record<string, unknown>;
  field: string;
  /** true=null 必须被拒绝（非空字段）；false=null 仍合法（可空字段） */
  rejected: boolean;
};

const cases: NullCase[] = [
  // 非空字段：显式 null 应返回 400，而不是继续执行
  {
    name: "UpdateUserDto.roleIds",
    cls: UpdateUserDto,
    payload: { roleIds: null },
    field: "roleIds",
    rejected: true,
  },
  {
    name: "UpdateUserDto.status",
    cls: UpdateUserDto,
    payload: { status: null },
    field: "status",
    rejected: true,
  },
  {
    name: "CreateUserDto.roleIds",
    cls: CreateUserDto,
    payload: {
      username: "admin",
      nickname: "管理员",
      password: "ValidPass123",
      roleIds: null,
    },
    field: "roleIds",
    rejected: true,
  },
  {
    name: "CreateRoleDto.dataScope",
    cls: CreateRoleDto,
    payload: { roleName: "管理员", roleKey: "admin", dataScope: null },
    field: "dataScope",
    rejected: true,
  },
  {
    name: "CreateRoleDto.deptIds",
    cls: CreateRoleDto,
    payload: { roleName: "管理员", roleKey: "admin", deptIds: null },
    field: "deptIds",
    rejected: true,
  },
  {
    name: "UpdateRoleDto.status",
    cls: UpdateRoleDto,
    payload: { status: null },
    field: "status",
    rejected: true,
  },
  {
    name: "UpdateMenuDto.parentId",
    cls: UpdateMenuDto,
    payload: { parentId: null },
    field: "parentId",
    rejected: true,
  },
  {
    name: "UpdateMenuDto.metaInfo",
    cls: UpdateMenuDto,
    payload: { metaInfo: null },
    field: "metaInfo",
    rejected: true,
  },
  {
    name: "UpdateDeptDto.parentId",
    cls: UpdateDeptDto,
    payload: { parentId: null },
    field: "parentId",
    rejected: true,
  },
  {
    name: "UpdateDeptDto.orderNum",
    cls: UpdateDeptDto,
    payload: { orderNum: null },
    field: "orderNum",
    rejected: true,
  },
  // 可空字段：null 表示“清空”，必须继续合法
  {
    name: "UpdateUserDto.deptId",
    cls: UpdateUserDto,
    payload: { deptId: null },
    field: "deptId",
    rejected: false,
  },
  {
    name: "UpdateUserDto.email",
    cls: UpdateUserDto,
    payload: { email: null },
    field: "email",
    rejected: false,
  },
  {
    name: "CreateRoleDto.remark",
    cls: CreateRoleDto,
    payload: { roleName: "管理员", roleKey: "admin", remark: null },
    field: "remark",
    rejected: false,
  },
  {
    name: "CreateMenuDto.path",
    cls: CreateMenuDto,
    payload: { menuName: "用户管理", path: null },
    field: "path",
    rejected: false,
  },
  {
    name: "CreateDeptDto.leader",
    cls: CreateDeptDto,
    payload: { deptName: "研发部", leader: null },
    field: "leader",
    rejected: false,
  },
];

describe.each(cases)("$name", ({ cls, payload, field, rejected }) => {
  it(rejected ? "null 应校验失败" : "null 应保持合法", async () => {
    const dto = plainToInstance(cls, payload);
    const errors = await validate(dto as object);
    const hasFieldError = errors.some((error) => error.property === field);
    expect(hasFieldError).toBe(rejected);
  });
});

describe("省略可选字段", () => {
  it("全部字段省略时更新 DTO 无校验错误", async () => {
    for (const cls of [UpdateUserDto, UpdateRoleDto, UpdateMenuDto, UpdateDeptDto]) {
      await expect(validate(new cls())).resolves.toHaveLength(0);
    }
  });
});

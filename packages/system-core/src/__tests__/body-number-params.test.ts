/**
 * @file 请求体数字字段的严格转换测试
 *
 * 回归（#28）：`@Type(() => Number)` 会把 `""` / `true` / `[]` 静默转成
 * `0` / `1` / `0`，`PATCH /sys-users/batch/status { "status": "" }` 因此会把
 * 最多 100 个用户停用。改用 `@ToInt()` 后，非法值保持原样并由校验器拒绝。
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { BatchUpdateUserStatusDto } from "../user/dto/batch-update-user-status.dto";
import { CreateUserDto } from "../user/dto/create-user.dto";
import { UpdateUserDto } from "../user/dto/update-user.dto";
import { CreateRoleDto } from "../role/dto/create-role.dto";
import { UpdateRoleDto } from "../role/dto/update-role.dto";
import { CreateMenuDto } from "../menu/dto/create-menu.dto";
import { UpdateMenuDto } from "../menu/dto/update-menu.dto";
import { CreateDeptDto } from "../dept/dto/create-dept.dto";
import { UpdateDeptDto } from "../dept/dto/update-dept.dto";

type NumberFieldCase = {
  name: string;
  cls: new () => object;
  field: string;
  payload?: Record<string, unknown>;
  validRaw: string;
  validValue: number;
};

const cases: NumberFieldCase[] = [
  {
    name: "BatchUpdateUserStatusDto.status",
    cls: BatchUpdateUserStatusDto,
    field: "status",
    payload: { ids: ["1"] },
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateUserDto.status",
    cls: CreateUserDto,
    field: "status",
    validRaw: "1",
    validValue: 1,
  },
  {
    name: "UpdateUserDto.status",
    cls: UpdateUserDto,
    field: "status",
    validRaw: "1",
    validValue: 1,
  },
  {
    name: "CreateRoleDto.roleSort",
    cls: CreateRoleDto,
    field: "roleSort",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateRoleDto.dataScope",
    cls: CreateRoleDto,
    field: "dataScope",
    validRaw: "1",
    validValue: 1,
  },
  {
    name: "CreateRoleDto.status",
    cls: CreateRoleDto,
    field: "status",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateRoleDto.roleSort",
    cls: UpdateRoleDto,
    field: "roleSort",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateRoleDto.dataScope",
    cls: UpdateRoleDto,
    field: "dataScope",
    validRaw: "1",
    validValue: 1,
  },
  {
    name: "UpdateRoleDto.status",
    cls: UpdateRoleDto,
    field: "status",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateMenuDto.menuType",
    cls: CreateMenuDto,
    field: "menuType",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateMenuDto.orderNum",
    cls: CreateMenuDto,
    field: "orderNum",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateMenuDto.status",
    cls: CreateMenuDto,
    field: "status",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateMenuDto.menuType",
    cls: UpdateMenuDto,
    field: "menuType",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateMenuDto.orderNum",
    cls: UpdateMenuDto,
    field: "orderNum",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateMenuDto.status",
    cls: UpdateMenuDto,
    field: "status",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateDeptDto.orderNum",
    cls: CreateDeptDto,
    field: "orderNum",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "CreateDeptDto.status",
    cls: CreateDeptDto,
    field: "status",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateDeptDto.orderNum",
    cls: UpdateDeptDto,
    field: "orderNum",
    validRaw: "0",
    validValue: 0,
  },
  {
    name: "UpdateDeptDto.status",
    cls: UpdateDeptDto,
    field: "status",
    validRaw: "0",
    validValue: 0,
  },
];

/** 转换并校验，只返回指定字段上的错误 */
async function validateField(
  cls: new () => object,
  payload: Record<string, unknown>,
  field: string,
): Promise<{ dto: Record<string, unknown>; errorCount: number }> {
  const dto = plainToInstance(cls, payload) as Record<string, unknown>;
  const errors = await validate(dto);
  const fieldErrors = errors.filter((error) => error.property === field);
  return { dto, errorCount: fieldErrors.length };
}

const invalidValues: Array<[string, unknown]> = [
  ["空串", ""],
  ["纯空白串", "   "],
  ["布尔 true", true],
  ["空数组", []],
  ["小数", "1.5"],
  ["十六进制", "0x10"],
  ["科学计数法", "1e3"],
];

describe.each(cases)("$name", ({ cls, field, payload, validRaw, validValue }) => {
  it.each(invalidValues)(
    "非法值（%s）应返回校验错误",
    async (_label, raw) => {
      const { errorCount } = await validateField(
        cls,
        { ...payload, [field]: raw },
        field,
      );
      expect(errorCount).toBeGreaterThan(0);
    },
  );

  it("合法数字字符串应正常转换并通过校验", async () => {
    const { dto, errorCount } = await validateField(
      cls,
      { ...payload, [field]: validRaw },
      field,
    );
    expect(errorCount).toBe(0);
    expect(dto[field]).toBe(validValue);
  });
});

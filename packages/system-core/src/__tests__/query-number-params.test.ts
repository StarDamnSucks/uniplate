/**
 * @file 数字型查询参数的空串处理测试
 *
 * 回归（#57）：`@Type(() => Number)` 把 `?status=` 的空串转成 `0`，
 * `@IsIn([0, 1])` 于是通过：用户以为「没有筛选」，实际筛的是「停用」。
 * 现在空串（含纯空白）按未传处理，`"0"` 仍然是明确的筛选值。
 */
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { ListUserDto } from "../user/dto/list-user.dto";
import { ListRoleDto } from "../role/dto/list-role.dto";
import { MenuTreeQueryDto } from "../menu/dto/menu-tree-query.dto";
import { ListOperationLogDto } from "../log/dto/list-operation-log.dto";
import { ListLoginLogDto } from "../log/dto/list-login-log.dto";

type NumberQueryCase = {
  name: string;
  cls: new () => object;
  field: string;
};

const cases: NumberQueryCase[] = [
  { name: "ListUserDto.status", cls: ListUserDto, field: "status" },
  { name: "ListRoleDto.status", cls: ListRoleDto, field: "status" },
  { name: "MenuTreeQueryDto.menuType", cls: MenuTreeQueryDto, field: "menuType" },
  {
    name: "ListOperationLogDto.status",
    cls: ListOperationLogDto,
    field: "status",
  },
  {
    name: "ListOperationLogDto.businessType",
    cls: ListOperationLogDto,
    field: "businessType",
  },
  {
    name: "ListLoginLogDto.status",
    cls: ListLoginLogDto,
    field: "status",
  },
];

/** 把查询对象转成 DTO 并返回校验错误数 */
async function transformAndValidate(
  cls: new () => object,
  payload: Record<string, unknown>,
): Promise<{ dto: Record<string, unknown>; errorCount: number }> {
  const dto = plainToInstance(cls, payload) as Record<string, unknown>;
  const errors = await validate(dto);
  return { dto, errorCount: errors.length };
}

describe.each(cases)("$name", ({ cls, field }) => {
  it("空串应按未传处理并通过校验", async () => {
    const { dto, errorCount } = await transformAndValidate(cls, {
      [field]: "",
    });
    expect(errorCount).toBe(0);
    expect(dto[field]).toBeUndefined();
  });

  it("纯空白串应按未传处理并通过校验", async () => {
    const { dto, errorCount } = await transformAndValidate(cls, {
      [field]: "   ",
    });
    expect(errorCount).toBe(0);
    expect(dto[field]).toBeUndefined();
  });

  it('"0" 应保留为 0，不能被当成未传', async () => {
    const { dto, errorCount } = await transformAndValidate(cls, {
      [field]: "0",
    });
    expect(errorCount).toBe(0);
    expect(dto[field]).toBe(0);
  });

  it("非数字串应校验失败", async () => {
    const { errorCount } = await transformAndValidate(cls, {
      [field]: "abc",
    });
    expect(errorCount).toBeGreaterThan(0);
  });

  it.each([
    ["布尔 true", true],
    ["空数组", []],
    ["十六进制串", "0x10"],
    ["小数串", "1.5"],
  ])("%s 应校验失败，而不是被 Number() 静默转换", async (_label, raw) => {
    const { errorCount } = await transformAndValidate(cls, { [field]: raw });
    expect(errorCount).toBeGreaterThan(0);
  });
});

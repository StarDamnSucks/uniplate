/**
 * @file 表单枚举值解析
 *
 * 表单控件统一使用字符串值，提交前在这里收敛为 `@uniplate/contracts`
 * 的枚举类型，避免 `Number()` 产生裸 `number` 绕过契约联合类型。
 */
import {
  DATA_SCOPE,
  DATA_SCOPE_VALUES,
  MENU_TYPE,
  MENU_TYPE_VALUES,
  STATUS,
  STATUS_VALUES,
  type DataScope,
  type MenuType,
  type Status,
} from "@uniplate/contracts/client";

/** 把字符串解析为允许的枚举值，非法值回退到默认项 */
function parseEnumValue<T extends number>(
  value: string,
  allowed: readonly T[],
  fallback: T,
): T {
  if (value.trim() === "") return fallback;
  const parsed = Number(value);
  return allowed.find((item) => item === parsed) ?? fallback;
}

/** 解析用户/角色/菜单/部门的通用状态 */
export function parseStatus(value: string): Status {
  return parseEnumValue(value, STATUS_VALUES, STATUS.ENABLED);
}

/** 解析菜单类型 */
export function parseMenuType(value: string): MenuType {
  return parseEnumValue(value, MENU_TYPE_VALUES, MENU_TYPE.MENU);
}

/** 解析角色数据权限范围 */
export function parseDataScope(value: string): DataScope {
  return parseEnumValue(value, DATA_SCOPE_VALUES, DATA_SCOPE.SELF);
}

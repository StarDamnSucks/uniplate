/**
 * @file 领域枚举
 *
 * 前后端共用的状态/类型取值。后端 DTO 校验、前端选项与判断都从这里引用，
 * 避免同一个数字魔法值在两端各写一份后漂移。
 *
 * 注意：日志的 `status` 语义与通用启用状态相反（0 失败、1 成功），
 * 使用 {@link LOG_STATUS}，不要与 {@link STATUS} 混用。
 */

/** 通用启用状态（用户、角色、菜单、部门的 status 字段） */
export const STATUS = {
  /** 停用 */
  DISABLED: 0,
  /** 正常 */
  ENABLED: 1,
} as const;

/** 通用启用状态取值 */
export type Status = (typeof STATUS)[keyof typeof STATUS];

/** 通用启用状态取值数组（class-validator `@IsIn`、前端选项） */
export const STATUS_VALUES = [STATUS.DISABLED, STATUS.ENABLED] as const;

/** 菜单类型 */
export const MENU_TYPE = {
  /** 目录 */
  DIRECTORY: 0,
  /** 菜单 */
  MENU: 1,
  /** 按钮 */
  BUTTON: 2,
} as const;

/** 菜单类型取值 */
export type MenuType = (typeof MENU_TYPE)[keyof typeof MENU_TYPE];

/** 菜单类型取值数组 */
export const MENU_TYPE_VALUES = [
  MENU_TYPE.DIRECTORY,
  MENU_TYPE.MENU,
  MENU_TYPE.BUTTON,
] as const;

/** 数据权限范围 */
export const DATA_SCOPE = {
  /** 全部数据 */
  ALL: 1,
  /** 自定义部门 */
  CUSTOM: 2,
  /** 本部门 */
  DEPT: 3,
  /** 本部门及以下 */
  DEPT_AND_CHILD: 4,
  /** 仅本人 */
  SELF: 5,
} as const;

/** 数据权限范围取值 */
export type DataScope = (typeof DATA_SCOPE)[keyof typeof DATA_SCOPE];

/** 数据权限范围取值数组 */
export const DATA_SCOPE_VALUES = [
  DATA_SCOPE.ALL,
  DATA_SCOPE.CUSTOM,
  DATA_SCOPE.DEPT,
  DATA_SCOPE.DEPT_AND_CHILD,
  DATA_SCOPE.SELF,
] as const;

/** 日志状态（操作日志、登录日志：0 失败、1 成功） */
export const LOG_STATUS = {
  /** 失败 */
  FAILED: 0,
  /** 成功 */
  SUCCESS: 1,
} as const;

/** 日志状态取值 */
export type LogStatus = (typeof LOG_STATUS)[keyof typeof LOG_STATUS];

/** 日志状态取值数组 */
export const LOG_STATUS_VALUES = [LOG_STATUS.FAILED, LOG_STATUS.SUCCESS] as const;

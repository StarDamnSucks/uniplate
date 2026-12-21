/**
 * @file 前端领域模型
 *
 * 页面/组件只依赖这里的模型；`services/transform` 负责把 OpenAPI 契约
 * 转换为模型，`services/*` 与 `lib/*` 不再互相导出领域类型。
 *
 * 每个 `*_CONTRACT_MAP` 用 `satisfies Record<keyof Response, keyof Model>`
 * 做编译期覆盖：后端契约新增字段而 transform 未登记时 tsc 直接失败。
 */
import type {
  DeptOptionDto,
  DeptResponse,
  FeatureFlagResponse,
  LoginLogResponse,
  MenuResponse,
  OperationLogResponse,
  RoleResponse,
  UserDetailResponse,
  UserListItemResponse,
} from "./api";
import type {
  DataScope,
  LogStatus,
  MenuType,
  Status,
} from "@uniplate/contracts/client";

/** 用户 */
export interface TransformedUser {
  id: string;
  username: string;
  nickname: string;
  email?: string | undefined;
  phoneNumber?: string | undefined;
  avatar?: string | undefined;
  status: Status;
  isAdmin?: boolean | undefined;
  deptId?: string | undefined;
  deptName?: string | undefined;
  loginIp?: string | undefined;
  loginDate?: string | undefined;
  roleIds: string[];
  roles: Array<{ roleId: string; roleName: string }>;
  createTime: string;
  updateTime: string;
}

/** 角色 */
export interface TransformedRole {
  id: string;
  roleName: string;
  roleKey: string;
  roleSort: number;
  dataScope: DataScope;
  status: Status;
  isSystem: boolean;
  remark?: string | undefined;
  creatorId?: string | undefined;
  createTime: string;
  updaterId?: string | undefined;
  updateTime: string;
  deletedAt?: string | undefined;
}

/** 菜单（保留 menuId 字段名） */
export interface TransformedMenu {
  menuId: string;
  menuName: string;
  menuType: MenuType;
  routerName?: string | undefined;
  parentId: string;
  path?: string | undefined;
  permission?: string | undefined;
  metaInfo: string;
  status: Status;
  orderNum: number;
  remark?: string | undefined;
  creatorId?: string | undefined;
  createTime: string;
  updaterId?: string | undefined;
  updateTime: string;
  deletedAt?: string | undefined;
  children?: TransformedMenu[] | undefined;
}

/**
 * 部门下拉选项契约映射
 *
 * children 由后端 DeptOptionDto 递归声明，前端不再手写扩展。
 */

/** 部门下拉选项（/sys-depts/options） */
export interface TransformedDeptOption {
  id: string;
  deptName: string;
  parentId: string;
  children?: TransformedDeptOption[] | undefined;
}

/** 部门 */
export interface TransformedDept {
  id: string;
  deptName: string;
  parentId: string;
  ancestors: string;
  orderNum: number;
  leader?: string | undefined;
  phone?: string | undefined;
  email?: string | undefined;
  status: Status;
  creatorId?: string | undefined;
  createTime: string;
  updaterId?: string | undefined;
  updateTime: string;
  deletedAt?: string | undefined;
  children?: TransformedDept[] | undefined;
}

/** 功能开关（运行时 feature flag） */
export interface TransformedFeatureFlag {
  id: string;
  flagKey: string;
  description: string;
  enabled: boolean;
  rolloutPercent: number;
  targetUserIds: string[];
  targetRoleIds: string[];
  createTime: string;
  updateTime: string;
}

/** 部门选项契约覆盖 */
export const DEPT_OPTION_CONTRACT_MAP = {
  deptId: "id",
  deptName: "deptName",
  parentId: "parentId",
  children: "children",
} as const satisfies Record<keyof DeptOptionDto, keyof TransformedDeptOption>;

/** 操作日志 */
export interface TransformedOperationLog {
  id: string;
  title: string;
  businessType: number;
  method: string;
  requestMethod: string;
  operatorType: number;
  userId?: string | undefined;
  operName: string;
  deptId?: string | undefined;
  deptName: string;
  operUrl: string;
  operIp: string;
  operLocation: string;
  operParam: string;
  jsonResult: string;
  status: LogStatus;
  errorMsg?: string | undefined;
  operTime: string;
  costTime: number;
}

/** 登录日志 */
export interface TransformedLoginLog {
  id: string;
  username: string;
  ipaddr: string;
  loginLocation: string;
  browser: string;
  os: string;
  status: LogStatus;
  msg: string;
  loginTime: string;
}

/** 用户列表/详情契约字段并集 */
type UserContractField = keyof UserListItemResponse | keyof UserDetailResponse;

/** 用户契约字段 → 模型字段（新增契约字段未登记时 tsc 失败） */
export const USER_CONTRACT_MAP = {
  userId: "id",
  username: "username",
  nickname: "nickname",
  email: "email",
  phoneNumber: "phoneNumber",
  avatar: "avatar",
  status: "status",
  isAdmin: "isAdmin",
  deptId: "deptId",
  dept: "deptName",
  loginIp: "loginIp",
  loginDate: "loginDate",
  createTime: "createTime",
  updateTime: "updateTime",
  deptName: "deptName",
  roleIds: "roleIds",
  roles: "roles",
} as const satisfies Record<UserContractField, keyof TransformedUser>;

/** 角色契约覆盖 */
export const ROLE_CONTRACT_MAP = {
  roleId: "id",
  roleName: "roleName",
  roleKey: "roleKey",
  roleSort: "roleSort",
  dataScope: "dataScope",
  status: "status",
  isSystem: "isSystem",
  remark: "remark",
  creatorId: "creatorId",
  createTime: "createTime",
  updaterId: "updaterId",
  updateTime: "updateTime",
  deletedAt: "deletedAt",
} as const satisfies Record<keyof RoleResponse, keyof TransformedRole>;

/** 菜单契约覆盖 */
export const MENU_CONTRACT_MAP = {
  menuId: "menuId",
  menuName: "menuName",
  menuType: "menuType",
  orderNum: "orderNum",
  routerName: "routerName",
  parentId: "parentId",
  path: "path",
  permission: "permission",
  metaInfo: "metaInfo",
  status: "status",
  remark: "remark",
  creatorId: "creatorId",
  createTime: "createTime",
  updaterId: "updaterId",
  updateTime: "updateTime",
  deletedAt: "deletedAt",
  children: "children",
} as const satisfies Record<keyof MenuResponse, keyof TransformedMenu>;

/** 部门契约覆盖 */
export const DEPT_CONTRACT_MAP = {
  deptId: "id",
  parentId: "parentId",
  ancestors: "ancestors",
  deptName: "deptName",
  orderNum: "orderNum",
  leaderName: "leader",
  phone: "phone",
  email: "email",
  status: "status",
  creatorId: "creatorId",
  createTime: "createTime",
  updaterId: "updaterId",
  updateTime: "updateTime",
  deletedAt: "deletedAt",
  children: "children",
} as const satisfies Record<keyof DeptResponse, keyof TransformedDept>;

/** 功能开关契约覆盖 */
export const FEATURE_FLAG_CONTRACT_MAP = {
  flagId: "id",
  flagKey: "flagKey",
  description: "description",
  enabled: "enabled",
  rolloutPercent: "rolloutPercent",
  targetUserIds: "targetUserIds",
  targetRoleIds: "targetRoleIds",
  createTime: "createTime",
  updateTime: "updateTime",
} as const satisfies Record<
  keyof FeatureFlagResponse,
  keyof TransformedFeatureFlag
>;

/** 操作日志契约覆盖（详情响应包含摘要全部字段） */
export const OPERATION_LOG_CONTRACT_MAP = {
  operationId: "id",
  businessType: "businessType",
  requestMethod: "requestMethod",
  requestModule: "title",
  requestUrl: "operUrl",
  calledMethod: "method",
  operatorType: "operatorType",
  userId: "userId",
  username: "operName",
  operatorIp: "operIp",
  operatorLocation: "operLocation",
  deptId: "deptId",
  deptName: "deptName",
  status: "status",
  costTime: "costTime",
  operationTime: "operTime",
  operationParam: "operParam",
  operationResult: "jsonResult",
  errorStack: "errorMsg",
} as const satisfies Record<
  keyof OperationLogResponse,
  keyof TransformedOperationLog
>;

/** 登录日志契约覆盖 */
export const LOGIN_LOG_CONTRACT_MAP = {
  infoId: "id",
  username: "username",
  ipAddress: "ipaddr",
  loginLocation: "loginLocation",
  browser: "browser",
  operationSystem: "os",
  status: "status",
  msg: "msg",
  loginTime: "loginTime",
} as const satisfies Record<keyof LoginLogResponse, keyof TransformedLoginLog>;

/** 页面使用的领域模型别名 */
export type SysUser = TransformedUser;
export type SysRole = TransformedRole;
export type SysMenu = TransformedMenu;
export type SysDept = TransformedDept;
export type SysDeptOption = TransformedDeptOption;
export type SysFeatureFlag = TransformedFeatureFlag;
export type OperationLog = TransformedOperationLog;
export type LoginLog = TransformedLoginLog;

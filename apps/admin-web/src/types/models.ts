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
  LoginLogResponse,
  MenuResponse,
  OperationLogResponse,
  RoleResponse,
  UserDetailResponse,
  UserListItemResponse,
} from "./api";

/** 用户 */
export interface TransformedUser {
  id: string;
  username: string;
  nickname: string;
  email?: string;
  phoneNumber?: string;
  avatar?: string;
  status: number;
  isAdmin?: boolean;
  deptId?: string;
  deptName?: string;
  loginIp?: string;
  loginDate?: string;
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
  dataScope: number;
  status: number;
  isSystem: boolean;
  remark?: string;
  creatorId?: string;
  createTime: string;
  updaterId?: string;
  updateTime: string;
  deletedAt?: string;
}

/** 菜单（保留 menuId 字段名） */
export interface TransformedMenu {
  menuId: string;
  menuName: string;
  menuType: number;
  routerName?: string;
  parentId: string;
  path?: string;
  permission?: string;
  metaInfo: string;
  status: number;
  orderNum: number;
  remark?: string;
  creatorId?: string;
  createTime: string;
  updaterId?: string;
  updateTime: string;
  deletedAt?: string;
  children?: TransformedMenu[];
}

/**
 * 部门下拉选项原始响应
 *
 * 生成 DTO 只声明三字段，但后端 listOptions 实际返回 buildTree 后的
 * `children` 数组；这里补上递归 children，避免把树当扁平列表。
 */
export interface DeptOptionResponse extends DeptOptionDto {
  children?: DeptOptionResponse[];
}

/** 部门下拉选项（/sys-depts/options） */
export interface TransformedDeptOption {
  id: string;
  deptName: string;
  parentId: string;
  children?: TransformedDeptOption[];
}

/** 部门 */
export interface TransformedDept {
  id: string;
  deptName: string;
  parentId: string;
  ancestors: string;
  orderNum: number;
  leader?: string;
  phone?: string;
  email?: string;
  status: number;
  creatorId?: string;
  createTime: string;
  updaterId?: string;
  updateTime: string;
  deletedAt?: string;
  children?: TransformedDept[];
}

/** 部门选项契约覆盖 */
export const DEPT_OPTION_CONTRACT_MAP = {
  deptId: "id",
  deptName: "deptName",
  parentId: "parentId",
} as const satisfies Record<keyof DeptOptionDto, keyof TransformedDeptOption>;

/** 操作日志 */
export interface TransformedOperationLog {
  id: string;
  title: string;
  businessType: number;
  method: string;
  requestMethod: string;
  operatorType: number;
  userId?: string;
  operName: string;
  deptId?: string;
  deptName: string;
  operUrl: string;
  operIp: string;
  operLocation: string;
  operParam: string;
  jsonResult: string;
  status: number;
  errorMsg?: string;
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
  status: number;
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
export type OperationLog = TransformedOperationLog;
export type LoginLog = TransformedLoginLog;

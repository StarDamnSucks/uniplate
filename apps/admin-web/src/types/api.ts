/**
 * @file 后端请求契约类型
 *
 * 从 `api-schema.d.ts`（OpenAPI 生成物）导出的请求参数别名。
 * 前端 service 层只允许从这里引用请求类型，避免手写 DTO 与后端漂移。
 */

import type { components, operations } from "./api-schema";

/** OpenAPI 组件 schema 快捷访问 */
type Schemas = components["schemas"];

// ─── 认证 ────────────────────────────────────────────────────
export type LoginDto = Schemas["LoginDto"];
export type LoginResponse = Schemas["LoginResponseDto"];
export type CurrentUserResponse = Schemas["CurrentUserResponseDto"];
export type SuccessResponse = Schemas["SuccessResponseDto"];
export type CountResponse = Schemas["CountResponseDto"];
export type DeleteAccountDto = Schemas["DeleteAccountDto"];
export type AccountDataExport = Schemas["AccountDataExportDto"];

// ─── 用户 ────────────────────────────────────────────────────
export type CreateUserDto = Schemas["CreateUserDto"];
export type UpdateUserDto = Schemas["UpdateUserDto"];
export type ResetUserPasswordDto = Schemas["ResetUserPasswordDto"];
export type BatchUpdateUserStatusDto = Schemas["BatchUpdateUserStatusDto"];
export type BatchRemoveUserDto = Schemas["BatchRemoveUserDto"];
export type UserListResponse = Schemas["UserListResponseDto"];
export type UserDetailResponse = Schemas["UserDetailResponseDto"];
export type UserListItemResponse = Schemas["UserListItemResponseDto"];
export type ListUserQuery = NonNullable<
  operations["SysUserController_list"]["parameters"]["query"]
>;

// ─── 角色 ────────────────────────────────────────────────────
export type CreateRoleDto = Schemas["CreateRoleDto"];
export type UpdateRoleDto = Schemas["UpdateRoleDto"];
export type AssignMenusDto = Schemas["AssignMenusDto"];
export type AssignDeptsDto = Schemas["AssignDeptsDto"];
export type RoleListResponse = Schemas["RoleListResponseDto"];
export type RoleResponse = Schemas["RoleResponseDto"];
export type ListRoleQuery = NonNullable<
  operations["SysRoleController_list"]["parameters"]["query"]
>;

// ─── 菜单 ────────────────────────────────────────────────────
export type CreateMenuDto = Schemas["CreateMenuDto"];
export type UpdateMenuDto = Schemas["UpdateMenuDto"];
export type MenuResponse = Schemas["MenuResponseDto"];
export type MenuTreeQuery = NonNullable<
  operations["SysMenuController_tree"]["parameters"]["query"]
>;

// ─── 部门 ────────────────────────────────────────────────────
export type CreateDeptDto = Schemas["CreateDeptDto"];
export type UpdateDeptDto = Schemas["UpdateDeptDto"];
export type DeptResponse = Schemas["DeptResponseDto"];
export type DeptOptionDto = Schemas["DeptOptionDto"];
export type DeptRemoveResponse = Schemas["DeptRemoveResponseDto"];

// ─── 功能开关 ────────────────────────────────────────────────
export type CreateFeatureFlagDto = Schemas["CreateFeatureFlagDto"];
export type UpdateFeatureFlagDto = Schemas["UpdateFeatureFlagDto"];
export type FeatureFlagResponse = Schemas["FeatureFlagResponseDto"];
export type FeatureFlagListResponse = Schemas["FeatureFlagListResponseDto"];
export type ListFeatureFlagQuery = NonNullable<
  operations["SysFeatureFlagController_list"]["parameters"]["query"]
>;

// ─── 日志 ────────────────────────────────────────────────────
export type OperationLogSummary = Schemas["OperationLogSummaryDto"];
export type OperationLogListResponse = Schemas["OperationLogListResponseDto"];
export type OperationLogResponse = Schemas["OperationLogResponseDto"];
export type LoginLogListResponse = Schemas["LoginLogListResponseDto"];
export type LoginLogResponse = Schemas["LoginLogResponseDto"];
export type LogCleanupTaskAccepted = Schemas["LogCleanupTaskAcceptedDto"];
export type LogCleanupTaskResponse = Schemas["LogCleanupTaskResponseDto"];
export type LogCleanupTaskStatus = LogCleanupTaskResponse["status"];
export type LogCleanupTaskDomain = LogCleanupTaskResponse["domain"];
export type SensitiveFieldsResponse = Schemas["SensitiveFieldsResponseDto"];
export type ListOperationLogQuery = NonNullable<
  operations["SysLogController_getOperationLogs"]["parameters"]["query"]
>;
export type ListLoginLogQuery = NonNullable<
  operations["SysLogController_getLoginLogs"]["parameters"]["query"]
>;

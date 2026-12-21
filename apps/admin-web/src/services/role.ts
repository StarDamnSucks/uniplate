import type {
  AssignDeptsDto,
  CreateRoleDto,
  ListRoleQuery,
  RoleListResponse,
  RoleResponse,
  SuccessResponse,
  UpdateRoleDto,
} from "@/types/api";
import api, {
  idempotencyConfig,
  signalConfig,
  transformPaginated,
  unwrap,
} from "./api";
import { transformRole } from "./transform/index";

/** 角色列表项 */
export type { SysRole } from "@/types/models";

/** 创建角色参数（来自 OpenAPI 契约） */
export type CreateRoleParams = CreateRoleDto;

/** 更新角色参数（来自 OpenAPI 契约） */
export type UpdateRoleParams = UpdateRoleDto;

/** 分页查询参数（来自 OpenAPI 契约） */
export type ListRoleParams = ListRoleQuery;

/** 获取角色列表 */
export function getRoles(params: ListRoleParams, signal?: AbortSignal) {
  return api
    .get<RoleListResponse>("/sys-roles", { params, ...signalConfig(signal) })
    .then(unwrap)
    .then(transformPaginated(transformRole));
}

/** 获取表单选项用的启用角色列表 */
export function getRoleOptions(signal?: AbortSignal) {
  return api
    .get<RoleResponse[]>("/sys-roles/options", { ...signalConfig(signal) })
    .then(unwrap)
    .then((rows) => rows.map(transformRole));
}

/** 创建角色 */
export function createRole(data: CreateRoleParams, idempotencyKey?: string) {
  return api
    .post<RoleResponse>("/sys-roles", data, idempotencyConfig(idempotencyKey))
    .then(unwrap)
    .then(transformRole);
}

/** 更新角色 */
export function updateRole(id: string, data: UpdateRoleParams) {
  return api
    .patch<RoleResponse>(`/sys-roles/${id}`, data)
    .then(unwrap)
    .then(transformRole);
}

/** 删除角色 */
export function deleteRole(id: string) {
  return api.delete<SuccessResponse>(`/sys-roles/${id}`).then(unwrap);
}

/** 获取角色关联的菜单ID列表 */
export function getRoleMenus(roleId: string, signal?: AbortSignal) {
  return api
    .get<string[]>(`/sys-roles/${roleId}/menus`, { ...signalConfig(signal) })
    .then(unwrap);
}

/** 获取角色自定义数据权限部门 ID 列表 */
export function getRoleDepts(roleId: string, signal?: AbortSignal) {
  return api
    .get<string[]>(`/sys-roles/${roleId}/depts`, { ...signalConfig(signal) })
    .then(unwrap);
}

/** 分配角色自定义数据权限部门 */
export function assignRoleDepts(roleId: string, deptIds: string[]) {
  const body: AssignDeptsDto = { deptIds };
  return api
    .put<SuccessResponse>(`/sys-roles/${roleId}/depts`, body)
    .then(unwrap);
}

/** 分配角色菜单 */
export function assignRoleMenus(roleId: string, menuIds: string[]) {
  return api
    .put<SuccessResponse>(`/sys-roles/${roleId}/menus`, { menuIds })
    .then(unwrap);
}

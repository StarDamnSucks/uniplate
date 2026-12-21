import type {
  CountResponse,
  CreateUserDto,
  ListUserQuery,
  ResetUserPasswordDto,
  SuccessResponse,
  UpdateUserDto,
  UserDetailResponse,
  UserListResponse,
} from "@/types/api";
import api, {
  idempotencyConfig,
  signalConfig,
  transformPaginated,
  unwrap,
} from "./api";
import { transformUser } from "./transform/index";
import type { Status } from "@uniplate/contracts/client";

/** 用户列表项 */
export type { SysUser } from "@/types/models";

/** 创建用户参数（来自 OpenAPI 契约） */
export type CreateUserParams = CreateUserDto;

/** 更新用户参数（来自 OpenAPI 契约） */
export type UpdateUserParams = UpdateUserDto;

/** 重置用户密码参数（来自 OpenAPI 契约） */
export type ResetUserPasswordParams = ResetUserPasswordDto;

/** 分页查询参数（来自 OpenAPI 契约） */
export type ListUserParams = ListUserQuery;

/** 获取用户列表 */
export function getUsers(params: ListUserParams, signal?: AbortSignal) {
  return api
    .get<UserListResponse>("/sys-users", { params, ...signalConfig(signal) })
    .then(unwrap)
    .then(transformPaginated(transformUser));
}

/** 创建用户 */
export function createUser(data: CreateUserParams, idempotencyKey?: string) {
  return api
    .post<UserDetailResponse>(
      "/sys-users",
      data,
      idempotencyConfig(idempotencyKey),
    )
    .then(unwrap)
    .then(transformUser);
}

/** 更新用户 */
export function updateUser(id: string, data: UpdateUserParams) {
  return api
    .patch<UserDetailResponse>(`/sys-users/${id}`, data)
    .then(unwrap)
    .then(transformUser);
}

/** 重置用户密码（需要 system:user:reset 权限） */
export function resetUserPassword(id: string, data: ResetUserPasswordParams) {
  return api
    .patch<SuccessResponse>(`/sys-users/${id}/password`, data)
    .then(unwrap);
}

/** 删除用户 */
export function deleteUser(id: string) {
  return api.delete<SuccessResponse>(`/sys-users/${id}`).then(unwrap);
}

/** 批量删除用户 */
export function batchDeleteUsers(ids: string[]) {
  return api
    .delete<CountResponse>("/sys-users/batch", { data: { ids } })
    .then(unwrap);
}

/** 批量启用/停用用户 */
export function batchUpdateUserStatus(ids: string[], status: Status) {
  return api
    .patch<CountResponse>("/sys-users/batch/status", { ids, status })
    .then(unwrap);
}

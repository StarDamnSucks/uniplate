import type {
  CreateDeptDto,
  DeptOptionDto,
  DeptRemoveResponse,
  DeptResponse,
  UpdateDeptDto,
} from "@/types/api";
import api, { idempotencyConfig, signalConfig, unwrap } from "./api";
import {
  transformDept,
  transformDeptOptionTree,
  transformDeptTree,
} from "./transform/index";

/** 部门项 */
export type { SysDept } from "@/types/models";

/** 部门下拉选项 */
export type { SysDeptOption } from "@/types/models";

/** 创建部门参数（来自 OpenAPI 契约） */
export type CreateDeptParams = CreateDeptDto;

/** 更新部门参数（来自 OpenAPI 契约） */
export type UpdateDeptParams = UpdateDeptDto;

/** 获取部门列表（树形结构） */
export function getDeptList(signal?: AbortSignal) {
  return api
    .get<DeptResponse[]>("/sys-depts", { ...signalConfig(signal) })
    .then(unwrap)
    .then(transformDeptTree);
}

/** 获取表单选项用的部门树（权限要求更宽松） */
export function getDeptOptions(signal?: AbortSignal) {
  return api
    .get<DeptOptionDto[]>("/sys-depts/options", { ...signalConfig(signal) })
    .then(unwrap)
    .then(transformDeptOptionTree);
}

/** 创建部门 */
export function createDept(data: CreateDeptParams, idempotencyKey?: string) {
  return api
    .post<DeptResponse>("/sys-depts", data, idempotencyConfig(idempotencyKey))
    .then(unwrap)
    .then(transformDept);
}

/** 更新部门 */
export function updateDept(id: string, data: UpdateDeptParams) {
  return api
    .patch<DeptResponse>(`/sys-depts/${id}`, data)
    .then(unwrap)
    .then(transformDept);
}

/** 删除部门 */
/** 删除部门的返回：部门详情 + 受影响的自定义数据权限角色 */
export type DeleteDeptResult = DeptRemoveResponse;

export function deleteDept(id: string) {
  return api.delete<DeleteDeptResult>(`/sys-depts/${id}`).then(unwrap);
}

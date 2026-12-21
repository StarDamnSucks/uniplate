/**
 * @file 功能开关接口
 *
 * 管理端功能开关列表/创建/更新/删除；响应经 transformFeatureFlag 转为
 * 前端领域模型（flagId → id）。
 */

import type {
  CreateFeatureFlagDto,
  FeatureFlagListResponse,
  FeatureFlagResponse,
  ListFeatureFlagQuery,
  SuccessResponse,
  UpdateFeatureFlagDto,
} from "@/types/api";
import api, { signalConfig, transformPaginated, unwrap } from "./api";
import { transformFeatureFlag } from "./transform";

/** 列表项 */
export type { SysFeatureFlag } from "@/types/models";

/** 创建功能开关参数（来自 OpenAPI 契约） */
export type CreateFeatureFlagParams = CreateFeatureFlagDto;

/** 更新功能开关参数（来自 OpenAPI 契约） */
export type UpdateFeatureFlagParams = UpdateFeatureFlagDto;

/** 分页查询参数（来自 OpenAPI 契约） */
export type ListFeatureFlagParams = ListFeatureFlagQuery;

/** 获取功能开关列表 */
export function getFeatureFlags(
  params: ListFeatureFlagParams,
  signal?: AbortSignal,
) {
  return api
    .get<FeatureFlagListResponse>("/sys-feature-flags", {
      params,
      ...signalConfig(signal),
    })
    .then(unwrap)
    .then(transformPaginated(transformFeatureFlag));
}

/** 创建功能开关 */
export function createFeatureFlag(data: CreateFeatureFlagParams) {
  return api
    .post<FeatureFlagResponse>("/sys-feature-flags", data)
    .then(unwrap)
    .then(transformFeatureFlag);
}

/** 更新功能开关 */
export function updateFeatureFlag(id: string, data: UpdateFeatureFlagParams) {
  return api
    .patch<FeatureFlagResponse>(`/sys-feature-flags/${id}`, data)
    .then(unwrap)
    .then(transformFeatureFlag);
}

/** 删除功能开关 */
export function deleteFeatureFlag(id: string) {
  return api.delete<SuccessResponse>(`/sys-feature-flags/${id}`).then(unwrap);
}

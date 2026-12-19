/**
 * @file 敏感信息查看服务
 *
 * 列表接口只下发掩码值；完整值必须向服务端显式请求，由服务端校验数据
 * 权限、读取目标记录并写入审计。前端无法自行声明「已查看」，也无法
 * 绕过审计拿到明文。
 */

import api, { unwrap } from "./api";
import type { SensitiveFieldsResponse } from "@/types/api";

/** 可查看敏感字段的场景（与后端 scene 标识一致） */
export type SensitiveScene = "user-list" | "dept-list" | "login-log";

/** 场景 → 服务端读取接口 */
const SCENE_ENDPOINTS: Record<SensitiveScene, (targetId: string) => string> = {
  "user-list": (id) => `/sys-users/${id}/sensitive`,
  "dept-list": (id) => `/sys-depts/${id}/sensitive`,
  "login-log": (id) => `/sys-logs/logins/${id}/sensitive`,
};

/**
 * 请求一条记录的全部（或单个）敏感字段
 *
 * @param scene - 场景标识
 * @param targetId - 目标记录主键
 * @param field - 只取单个字段；省略时返回全部可查看字段
 * @returns 字段名 → 明文值
 */
export async function revealSensitiveFields(
  scene: SensitiveScene,
  targetId: string,
  field?: string,
): Promise<Record<string, string | null>> {
  const response = await api
    .get<SensitiveFieldsResponse>(SCENE_ENDPOINTS[scene](targetId), {
      params: field ? { field } : undefined,
    })
    .then(unwrap);
  return response.fields;
}

/**
 * 请求单个敏感字段
 *
 * @param scene - 场景标识
 * @param targetId - 目标记录主键
 * @param field - 字段名
 * @returns 明文值；字段为空时返回 null
 */
export async function revealSensitiveField(
  scene: SensitiveScene,
  targetId: string,
  field: string,
): Promise<string | null> {
  const fields = await revealSensitiveFields(scene, targetId, field);
  return fields[field] ?? null;
}

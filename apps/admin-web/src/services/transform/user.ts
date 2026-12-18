import type { UserDetailResponse, UserListItemResponse } from "@/types/api";
import type { TransformedUser } from "@/types/models";
import { STATUS } from "@uniplate/contracts/client";

import { optString, reqString } from "./common";

/** 用户接口原始响应（列表或详情） */
type UserResponse = UserListItemResponse | UserDetailResponse;

/** 后端返回的原始用户字段 → TransformedUser */
export function transformUser(raw: UserResponse): TransformedUser {
  const list = raw as Partial<UserListItemResponse>;

  return {
    id: raw.userId != null ? String(raw.userId) : "",
    username: reqString(raw.username),
    nickname: reqString(raw.nickname),
    email: optString(raw.email),
    phoneNumber: optString(raw.phoneNumber),
    avatar: optString(raw.avatar),
    status: raw.status ?? STATUS.ENABLED,
    isAdmin: Boolean(raw.isAdmin),
    deptId: raw.deptId != null ? String(raw.deptId) : undefined,
    deptName:
      optString(list.deptName) ??
      ("dept" in raw ? optString(raw.dept?.deptName) : undefined),
    loginIp: optString(list.loginIp),
    loginDate: optString(list.loginDate),
    roleIds: Array.isArray(list.roleIds) ? list.roleIds.map(String) : [],
    roles: Array.isArray(list.roles)
      ? list.roles.map((role) => ({
          roleId: String(role.roleId ?? ""),
          roleName: String(role.roleName ?? ""),
        }))
      : [],
    createTime: reqString(raw.createTime),
    updateTime: reqString(raw.updateTime),
  };
}

import type { RoleResponse } from "@/types/api";
import type { TransformedRole } from "@/types/models";
import { DATA_SCOPE, STATUS } from "@uniplate/contracts/client";

import { optString, reqString } from "./common";

/** 后端返回的原始角色字段 → TransformedRole */
export function transformRole(raw: RoleResponse): TransformedRole {
  return {
    id: raw.roleId != null ? String(raw.roleId) : "",
    roleName: reqString(raw.roleName),
    roleKey: reqString(raw.roleKey),
    roleSort: raw.roleSort != null ? Number(raw.roleSort) : 0,
    dataScope: raw.dataScope ?? DATA_SCOPE.SELF,
    status: raw.status ?? STATUS.ENABLED,
    isSystem: Boolean(raw.isSystem),
    remark: optString(raw.remark),
    creatorId: optString(raw.creatorId),
    createTime: reqString(raw.createTime),
    updaterId: optString(raw.updaterId),
    updateTime: reqString(raw.updateTime),
    deletedAt: optString(raw.deletedAt),
  };
}

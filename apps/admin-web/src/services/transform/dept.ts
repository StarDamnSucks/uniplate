import type { DeptOptionDto, DeptResponse } from "@/types/api";
import type { TransformedDept, TransformedDeptOption } from "@/types/models";
import { STATUS } from "@uniplate/contracts/client";

import { optString, reqString } from "./common";

/** 后端返回的原始部门字段 → TransformedDept */
export function transformDept(raw: DeptResponse): TransformedDept {
  return {
    id: raw.deptId != null ? String(raw.deptId) : "",
    deptName: reqString(raw.deptName),
    parentId: raw.parentId != null ? String(raw.parentId) : "0",
    ancestors: reqString(raw.ancestors),
    orderNum: raw.orderNum != null ? Number(raw.orderNum) : 0,
    leader: optString(raw.leaderName),
    phone: optString(raw.phone),
    email: optString(raw.email),
    status: raw.status ?? STATUS.ENABLED,
    creatorId: optString(raw.creatorId),
    createTime: reqString(raw.createTime),
    updaterId: optString(raw.updaterId),
    updateTime: reqString(raw.updateTime),
    deletedAt: optString(raw.deletedAt),
  };
}

/** 部门树转换（递归） */
export function transformDeptTree(raw: DeptResponse[]): TransformedDept[] {
  return raw.map((item) => {
    const dept = transformDept(item);
    if (item.children?.length) {
      dept.children = transformDeptTree(item.children);
    }
    return dept;
  });
}

/** 部门下拉选项转换 */
export function transformDeptOption(raw: DeptOptionDto): TransformedDeptOption {
  return {
    id: raw.deptId != null ? String(raw.deptId) : "",
    deptName: reqString(raw.deptName),
    parentId: raw.parentId != null ? String(raw.parentId) : "0",
  };
}

/** 部门下拉选项树转换（递归） */
export function transformDeptOptionTree(
  raw: DeptOptionDto[],
): TransformedDeptOption[] {
  return raw.map((item) => {
    const dept = transformDeptOption(item);
    if (item.children?.length) {
      dept.children = transformDeptOptionTree(item.children);
    }
    return dept;
  });
}

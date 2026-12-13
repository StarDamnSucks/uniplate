import type { MenuResponse } from "@/types/api";
import type { TransformedMenu } from "@/types/models";

import { optString, reqString } from "./common";

/** 后端返回的原始菜单字段 → TransformedMenu */
export function transformMenu(raw: MenuResponse): TransformedMenu {
  return {
    menuId: raw.menuId != null ? String(raw.menuId) : "",
    menuName: reqString(raw.menuName),
    menuType: raw.menuType != null ? Number(raw.menuType) : 0,
    routerName: optString(raw.routerName),
    parentId: raw.parentId != null ? String(raw.parentId) : "0",
    path: optString(raw.path),
    permission: optString(raw.permission),
    metaInfo: reqString(raw.metaInfo),
    status: raw.status != null ? Number(raw.status) : 1,
    orderNum: raw.orderNum != null ? Number(raw.orderNum) : 0,
    remark: optString(raw.remark),
    creatorId: optString(raw.creatorId),
    createTime: reqString(raw.createTime),
    updaterId: optString(raw.updaterId),
    updateTime: reqString(raw.updateTime),
    deletedAt: optString(raw.deletedAt),
  };
}

/** 菜单树转换（递归） */
export function transformMenuTree(raw: MenuResponse[]): TransformedMenu[] {
  return raw.map((item) => {
    const menu = transformMenu(item);
    if (item.children?.length) {
      menu.children = transformMenuTree(item.children);
    }
    return menu;
  });
}

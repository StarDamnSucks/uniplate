import type { CreateMenuDto, MenuResponse, UpdateMenuDto } from "@/types/api";
import api, { idempotencyConfig, signalConfig, unwrap } from "./api";
import { transformMenu, transformMenuTree } from "./transform/index";

/** 菜单项 */
export type { SysMenu } from "@/types/models";

/** 创建菜单参数（来自 OpenAPI 契约） */
export type CreateMenuParams = CreateMenuDto;

/** 更新菜单参数（来自 OpenAPI 契约） */
export type UpdateMenuParams = UpdateMenuDto;

/**
 * 查询管理用全量菜单树
 *
 * 包含已停用菜单与按钮类型，需具备菜单或角色查看权限。
 */
export function getAllMenus(signal?: AbortSignal) {
  return api
    .get<MenuResponse[]>("/sys-menus", { ...signalConfig(signal) })
    .then(unwrap)
    .then(transformMenuTree);
}

/** 查询当前用户可见的导航菜单树 */
export function getMenuTree(menuType?: number, signal?: AbortSignal) {
  return api
    .get<MenuResponse[]>("/sys-menus/tree", {
      params: menuType !== undefined ? { menuType } : undefined,
      ...signalConfig(signal),
    })
    .then(unwrap)
    .then(transformMenuTree);
}

/** 创建菜单 */
export function createMenu(data: CreateMenuParams, idempotencyKey?: string) {
  return api
    .post<MenuResponse>("/sys-menus", data, idempotencyConfig(idempotencyKey))
    .then(unwrap)
    .then(transformMenu);
}

/** 更新菜单 */
export function updateMenu(id: string, data: UpdateMenuParams) {
  return api
    .patch<MenuResponse>(`/sys-menus/${id}`, data)
    .then(unwrap)
    .then(transformMenu);
}

/** 删除菜单 */
export function deleteMenu(id: string) {
  return api.delete<MenuResponse>(`/sys-menus/${id}`).then(unwrap);
}

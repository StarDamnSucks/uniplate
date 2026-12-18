import type { SysMenu } from "@/services/menu";
import { flattenTree, pruneTree, type FlatTreeNode } from "@/lib/tree";
import { MENU_TREE_ACCESSORS } from "@/lib/tree-accessors";
import { MENU_TYPE } from "@uniplate/contracts/client";

export type FlatMenuOption = FlatTreeNode<SysMenu>;

export { MENU_TREE_ACCESSORS };

/** 展平菜单树为选项列表 */
export function flattenMenus(menus: SysMenu[]): FlatMenuOption[] {
  return flattenTree(menus, MENU_TREE_ACCESSORS);
}

/**
 * 构建父级菜单选项
 *
 * 编辑时传入待排除的 ID 集合（自身及后代），
 * 整棵子树都会被剪掉，避免选中成环。
 */
export function buildMenuParentOptions(
  menus: SysMenu[],
  blockedIds?: Set<string>,
): FlatMenuOption[] {
  const visible = blockedIds
    ? pruneTree(
        menus,
        (menu) => blockedIds.has(menu.menuId),
        MENU_TREE_ACCESSORS,
      )
    : menus;
  // 按钮不能作为父菜单
  const parents = pruneTree(
    visible,
    (menu) => menu.menuType === MENU_TYPE.BUTTON,
    MENU_TREE_ACCESSORS,
  );
  return flattenMenus(parents);
}

import type { SysMenu } from "@/services/menu";
import { MENU_TYPE } from "@uniplate/contracts/client";

/** 递归判断菜单是否存在被选中的后代（用于半选状态） */
export function hasSelectedDescendant(
  menu: SysMenu,
  selectedIds: ReadonlySet<string>,
): boolean {
  return (menu.children ?? []).some(
    (child) =>
      selectedIds.has(child.menuId) ||
      hasSelectedDescendant(child, selectedIds),
  );
}

/** 收集目标菜单的全部祖先 ID（按从上到下顺序） */
export function collectAncestorIds(
  menus: SysMenu[],
  targetId: string,
): string[] {
  const path: string[] = [];

  const visit = (nodes: SysMenu[], ancestors: string[]): boolean => {
    for (const node of nodes) {
      if (node.menuId === targetId) {
        path.push(...ancestors);
        return true;
      }
      if (visit(node.children ?? [], [...ancestors, node.menuId])) {
        return true;
      }
    }
    return false;
  };

  visit(menus, []);
  return path;
}

/**
 * 回收「仅为子项补齐祖先」而残留的空目录
 *
 * 勾选子项时会自动补齐祖先；取消勾选时若不回收，父目录会留在
 * sys_role_menu 却没有任何可展示子项，侧栏按「无可见子节点」整组隐藏，
 * 出现「保存成功但侧栏无变化」。
 *
 * 从叶子往根处理：目录（menuType=0）在没有任何已选后代时被移除；
 * 按钮/菜单只要自身被选中就保留。
 *
 * @param menus - 完整菜单树
 * @param selectedIds - 当前选中集合
 * @returns 移除空目录后的新集合（未发生变化时返回原集合引用）
 */
export function pruneEmptyAncestors(
  menus: SysMenu[],
  selectedIds: ReadonlySet<string>,
): ReadonlySet<string> {
  const next = new Set(selectedIds);

  const prune = (nodes: SysMenu[]): boolean => {
    let hasKept = false;
    for (const node of nodes) {
      const children = node.children ?? [];
      const childKept = children.length > 0 ? prune(children) : false;
      const selfSelected = next.has(node.menuId);

      // 目录只有在自身被选中且存在保留的后代时才留下；
      // 系统允许目录挂按钮（menuType=2 作为权限点）的实际用法为叶子，故统一按此规则。
      if (node.menuType === MENU_TYPE.DIRECTORY) {
        if (childKept) {
          hasKept = true;
        } else if (selfSelected) {
          next.delete(node.menuId);
        }
      } else if (selfSelected || childKept) {
        hasKept = true;
      }
    }
    return hasKept;
  };

  prune(menus);
  return next.size === selectedIds.size ? selectedIds : next;
}

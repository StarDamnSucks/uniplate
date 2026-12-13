/**
 * @file 菜单树过滤工具
 *
 * 从 SysMenuService 中提取的递归过滤函数，用于在构建完整菜单树后
 * 按 menuType 过滤节点。提供独立测试能力。
 */

import { Prisma } from "@prisma/client";

/** buildTree 返回的树节点类型（含 children 递归属性） */
export type MenuTreeNode = Prisma.SysMenuGetPayload<{}> & {
  children: MenuTreeNode[];
};

/**
 * 递归过滤菜单树
 *
 * 支持两种过滤模式：
 * - `targetType`：仅保留指定 menuType 的节点
 * - `excludeButtons`：排除按钮类型节点（menuType=2），保留目录和菜单
 *
 * 当父节点被过滤但其子节点保留时，父节点会被保留但以"折叠"状态返回
 * （仅含 children，其余属性可能不完整）
 *
 * @param tree - 完整的菜单树
 * @param targetType - 要保留的指定类型（可选，优先级高于 excludeButtons）
 * @param excludeButtons - 是否排除按钮类型（menuType=2）
 * @returns 过滤后的菜单树
 *
 * @example
 * // 只保留目录和菜单，排除按钮
 * const filtered = filterMenuTree(tree, undefined, true);
 *
 * // 只保留目录类型
 * const dirs = filterMenuTree(tree, 0);
 */
export function filterMenuTree(
  tree: MenuTreeNode[],
  targetType?: number,
  excludeButtons = false,
): MenuTreeNode[] {
  return tree.reduce<MenuTreeNode[]>((acc, node) => {
    const filteredChildren = node.children
      ? filterMenuTree(node.children, targetType, excludeButtons)
      : [];

    let keep = true;
    if (targetType !== undefined) {
      keep = node.menuType === targetType;
    } else if (excludeButtons) {
      keep = node.menuType !== 2;
    }

    if (!keep && filteredChildren.length > 0) {
      acc.push({ ...node, children: filteredChildren });
    } else if (keep) {
      acc.push({ ...node, children: filteredChildren });
    }

    return acc;
  }, []);
}

/**
 * 剔除停用菜单及其整棵子树
 *
 * 必须在建树之后做：若查询时先按 status=1 过滤，停用父目录的启用子节点
 * 会变成孤儿并被 buildTree 提升为根节点，前端侧栏会出现「停用目录下的
 * 页面变成顶级入口」。停用语义应隐藏整棵子树。
 */
export function filterActiveMenuTree(tree: MenuTreeNode[]): MenuTreeNode[] {
  return tree.flatMap((node) => {
    if (node.status !== 1) return [];
    return [
      {
        ...node,
        children: filterActiveMenuTree(node.children ?? []),
      },
    ];
  });
}

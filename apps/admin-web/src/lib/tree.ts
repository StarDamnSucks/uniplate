/**
 * @file 树形结构展示工具
 *
 * 统一树形表格与树形下拉的缩进步长，避免各页面分别使用
 * 12/16/18px 或 &nbsp; 造成视觉不一致。
 */

import type { CSSProperties } from "react";

/** 每级缩进像素 */
export const TREE_INDENT_STEP = 16;

/** 根据层级生成缩进样式 */
export function treeIndentStyle(depth: number): CSSProperties {
  return { paddingLeft: `${Math.max(depth, 0) * TREE_INDENT_STEP}px` };
}

/** 树节点访问器 */
export interface TreeAccessors<T> {
  getId: (node: T) => string;
  getLabel: (node: T) => string;
  getChildren: (node: T) => T[] | undefined;
}

/** 扁平化后的树节点 */
export interface FlatTreeNode<T> {
  item: T;
  id: string;
  label: string;
  level: number;
}

/** 展平树结构（深度优先） */
export function flattenTree<T>(
  nodes: T[],
  accessors: TreeAccessors<T>,
  level = 0,
): FlatTreeNode<T>[] {
  return nodes.flatMap((node) => [
    {
      item: node,
      id: accessors.getId(node),
      label: accessors.getLabel(node),
      level,
    },
    ...flattenTree(accessors.getChildren(node) ?? [], accessors, level + 1),
  ]);
}

/** 收集节点自身及所有后代 ID */
export function collectSubtreeIds<T>(
  node: T,
  accessors: TreeAccessors<T>,
): string[] {
  return [
    accessors.getId(node),
    ...(accessors.getChildren(node) ?? []).flatMap((child) =>
      collectSubtreeIds(child, accessors),
    ),
  ];
}

/** 在树中按 ID 查找节点 */
export function findTreeNode<T>(
  nodes: T[],
  id: string,
  accessors: TreeAccessors<T>,
): T | undefined {
  for (const node of nodes) {
    if (accessors.getId(node) === id) return node;
    const found = findTreeNode(
      accessors.getChildren(node) ?? [],
      id,
      accessors,
    );
    if (found) return found;
  }
  return undefined;
}

/** 删除命中节点及其整棵子树 */
export function pruneTree<T>(
  nodes: T[],
  shouldRemove: (node: T) => boolean,
  accessors: TreeAccessors<T>,
): T[] {
  return nodes
    .filter((node) => !shouldRemove(node))
    .map((node) => ({
      ...node,
      children: pruneTree(
        accessors.getChildren(node) ?? [],
        shouldRemove,
        accessors,
      ),
    }));
}

/** 过滤树节点，保留命中节点及其祖先 */
export function filterTree<T>(
  nodes: T[],
  predicate: (node: T) => boolean,
  accessors: TreeAccessors<T>,
): T[] {
  return nodes.flatMap((node) => {
    const children = filterTree(
      accessors.getChildren(node) ?? [],
      predicate,
      accessors,
    );
    if (!predicate(node) && children.length === 0) return [];
    return [{ ...node, children } as T];
  });
}

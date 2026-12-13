import type { SysDept } from "@/services/dept";
import { collectSubtreeIds, findTreeNode, flattenTree } from "@/lib/tree";
import { DEPT_TREE_ACCESSORS } from "@/lib/tree-accessors";

export { DEPT_TREE_ACCESSORS };

/** 展平树形结构为选项列表 */
export function flattenDepts(
  depts: SysDept[],
): { id: string; label: string; level: number }[] {
  return flattenTree(depts, DEPT_TREE_ACCESSORS).map(
    ({ id, label, level }) => ({ id, label, level }),
  );
}

/** 收集部门自身及所有后代 ID（用于编辑时排除成环选项） */
export function collectDeptSubtreeIds(dept: SysDept): string[] {
  return collectSubtreeIds(dept, DEPT_TREE_ACCESSORS);
}

/** 在树中按 ID 查找部门（含任意层级） */
export function findDeptById(
  depts: SysDept[],
  id: string,
): SysDept | undefined {
  return findTreeNode(depts, id, DEPT_TREE_ACCESSORS);
}

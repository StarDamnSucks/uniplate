/**
 * @file 共享树访问器
 *
 * 部门与菜单树在多个页面/弹窗中复用，统一维护访问器，避免各写一份后漂移。
 */
import type { SysDept, SysDeptOption, SysMenu } from "@/types/models";

import type { TreeAccessors } from "./tree";

/** 部门树访问器 */
export const DEPT_TREE_ACCESSORS: TreeAccessors<SysDept> = {
  getId: (dept) => dept.id,
  getLabel: (dept) => dept.deptName,
  getChildren: (dept) => dept.children,
};

/** 部门下拉选项树访问器 */
export const DEPT_OPTION_TREE_ACCESSORS: TreeAccessors<SysDeptOption> = {
  getId: (dept) => dept.id,
  getLabel: (dept) => dept.deptName,
  getChildren: (dept) => dept.children,
};

/** 菜单树访问器 */
export const MENU_TREE_ACCESSORS: TreeAccessors<SysMenu> = {
  getId: (menu) => menu.menuId,
  getLabel: (menu) => menu.menuName,
  getChildren: (menu) => menu.children,
};

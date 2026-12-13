/**
 * @file 嵌套关系软删除过滤
 *
 * Prisma 软删除扩展只作用于顶层 `delete`/`deleteMany`，对
 * `include`/`select` 的嵌套关系不生效（扩展文件已注明）。
 * 所有跨到 `sys_role` / `sys_dept` / `sys_menu` 的嵌套查询都必须显式带上
 * `deletedAt: null`，否则会把已软删的角色/部门当成有效数据。
 *
 * 这里把该约束收敛成常量与 helper，避免新增查询时漏写：
 * 评审时只需 grep 是否还有裸 `role: {}` / `dept: {}`。
 */

import type { Prisma } from "@prisma/client";

/** 启用且未软删的角色（鉴权、数据权限、角色回显通用） */
export const ACTIVE_ROLE_FILTER = {
  status: 1,
  deletedAt: null,
} satisfies Prisma.SysRoleWhereInput;

/** 未被软删除的角色（编辑回显等允许停用的场景） */
export const NOT_DELETED_ROLE_FILTER = {
  deletedAt: null,
} satisfies Prisma.SysRoleWhereInput;

/** 未被软删除的部门（数据权限关联、表单选项） */
export const NOT_DELETED_DEPT_FILTER = {
  deletedAt: null,
} satisfies Prisma.SysDeptWhereInput;

/** 未被软删除的菜单（菜单树、权限解析的 Prisma 侧过滤） */
export const NOT_DELETED_MENU_FILTER = {
  deletedAt: null,
} satisfies Prisma.SysMenuWhereInput;

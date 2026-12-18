/**
 * @file 菜单读模型
 *
 * 菜单树的 SELECT 投影、行类型、响应映射与编译期 DTO 对齐断言集中在这里。
 * 菜单树会写入 Redis 缓存，读回时 bigint 已是字符串、Date 已是 ISO 字符串，
 * 因此映射在写缓存之前完成：缓存里和响应里的都是同一种「线上形态」，
 * 不会再出现类型声称 bigint/Date 而运行时是 string 的假类型。
 */

import { Prisma } from "@prisma/client";
import { buildTree } from "@uniplate/server-core";
import type {
  DtoConforms,
  Expect,
  Serialized,
  TreeNode,
} from "@uniplate/server-core";
import type { MenuResponseDto } from "./dto/menu-response.dto";

/** 菜单树查询字段（与 MenuResponseDto 一一对应） */
export const MENU_SELECT = {
  menuId: true,
  menuName: true,
  menuType: true,
  orderNum: true,
  routerName: true,
  parentId: true,
  path: true,
  permission: true,
  metaInfo: true,
  status: true,
  remark: true,
  creatorId: true,
  createTime: true,
  updaterId: true,
  updateTime: true,
  deletedAt: true,
} satisfies Prisma.SysMenuSelect;

/** MENU_SELECT 的查询结果（主键为 bigint、时间为 Date，序列化后才是字符串） */
export type MenuSelectRow = Prisma.SysMenuGetPayload<{
  select: typeof MENU_SELECT;
}>;

/** 线上形态：JSON 序列化后的菜单行（缓存读回即为此形态） */
export type MenuWireRow = Serialized<MenuSelectRow>;

/** 菜单树节点（线上形态 + 递归 children） */
export type MenuTreeNode = TreeNode<MenuWireRow>;

/** 编译期断言：菜单树节点序列化后必须与 MenuResponseDto 完全一致 */
type _MenuTreeMatchesDto = Expect<DtoConforms<MenuTreeNode, MenuResponseDto>>;

/** 编译期断言：菜单行序列化后必须与 MenuResponseDto 去掉 children 的形状一致 */
type _MenuRowMatchesDto = Expect<
  DtoConforms<MenuWireRow, Omit<MenuResponseDto, "children">>
>;

/**
 * 将数据库行转换为线上形态
 *
 * bigint 转字符串、Date 转 ISO 字符串，与 ResponseTransformInterceptor 和
 * JSON 序列化的结果一致；缓存读写因此不需要再做任何类型转换。
 *
 * @param row - MENU_SELECT 查询结果
 * @returns 线上形态的菜单行
 */
export function toMenuWireRow(row: MenuSelectRow): MenuWireRow {
  return {
    ...row,
    menuId: String(row.menuId),
    parentId: String(row.parentId),
    creatorId: row.creatorId === null ? null : String(row.creatorId),
    updaterId: row.updaterId === null ? null : String(row.updaterId),
    createTime: row.createTime.toISOString(),
    updateTime: row.updateTime.toISOString(),
    deletedAt: row.deletedAt === null ? null : row.deletedAt.toISOString(),
  };
}

/**
 * 构建菜单树
 *
 * @param rows - MENU_SELECT 查询结果
 * @returns 线上形态的嵌套菜单树
 */
export function toMenuTree(rows: MenuSelectRow[]): MenuTreeNode[] {
  return buildTree(rows.map(toMenuWireRow), "menuId");
}

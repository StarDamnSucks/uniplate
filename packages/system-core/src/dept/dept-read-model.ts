/**
 * @file 部门读模型
 *
 * 部门树与部门选项的 SELECT 投影、行类型、响应映射与编译期 DTO 对齐断言集中在这里。
 * 部门树会写入 Redis 缓存，读回时 bigint 已是字符串、Date 已是 ISO 字符串，
 * 因此映射在写缓存之前完成：缓存里和响应里的都是同一种「线上形态」，
 * 不会再出现类型声称 bigint/Date 而运行时是 string 的假类型。
 */

import { Prisma } from "@prisma/client";
import { buildTree, maskPii } from "@uniplate/server-core";
import type {
  DtoConforms,
  Expect,
  PiiKind,
  Serialized,
  TreeNode,
} from "@uniplate/server-core";
import type { DeptOptionDto, DeptResponseDto } from "./dto/dept-response.dto";

/** 部门树查询字段（与 DeptResponseDto 一一对应） */
export const DEPT_SELECT = {
  deptId: true,
  parentId: true,
  ancestors: true,
  deptName: true,
  orderNum: true,
  leaderName: true,
  phone: true,
  email: true,
  status: true,
  creatorId: true,
  createTime: true,
  updaterId: true,
  updateTime: true,
  deletedAt: true,
} satisfies Prisma.SysDeptSelect;

/** DEPT_SELECT 的查询结果（主键为 bigint、时间为 Date，序列化后才是字符串） */
export type DeptSelectRow = Prisma.SysDeptGetPayload<{
  select: typeof DEPT_SELECT;
}>;

/** 线上形态：JSON 序列化后的部门行（缓存读回即为此形态） */
export type DeptWireRow = Serialized<DeptSelectRow>;

/** 部门树节点（线上形态 + 递归 children） */
export type DeptTreeNode = TreeNode<DeptWireRow>;

/** 编译期断言：部门树节点序列化后必须与 DeptResponseDto 完全一致 */
type _DeptTreeMatchesDto = Expect<DtoConforms<DeptTreeNode, DeptResponseDto>>;

/** 祖先节点不下发的 PII 字段 */
type DeptPiiField = "leaderName" | "phone" | "email";

/**
 * 部门响应中需要掩码的 PII 字段
 *
 * 部门树、增删改响应一律下发掩码值；完整值只能通过带审计的
 * `GET /sys-depts/:id/sensitive` 获取。
 *
 * 负责人姓名不下发掩码：它是列表的主要可读信息，且现有 UI 一直明文展示；
 * 电话与邮箱才是需要隐藏的联系方式。
 */
export const DEPT_PII_FIELDS = {
  phone: "phone",
  email: "email",
} as const satisfies Partial<Record<DeptPiiField, PiiKind>>;

/** 部门可显式查看的敏感字段名 */
export const DEPT_SENSITIVE_FIELDS = Object.keys(
  DEPT_PII_FIELDS,
) as (keyof typeof DEPT_PII_FIELDS)[];

/** 含 PII 字段的任意部门行（树节点、创建/更新响应等） */
interface DeptPiiCarrier {
  leaderName: string | null;
  phone: string | null;
  email: string | null;
}

/**
 * 掩码部门行中的 PII
 *
 * 泛型保留调用方的行结构，只替换联系方式字段的值；
 * 字段值已掩码时保持不变（maskPii 幂等）。
 *
 * @param row - 部门行
 * @returns 掩码后的同一结构
 */
export function maskDeptPii<T extends DeptPiiCarrier>(row: T): T {
  const masked = {
    ...row,
    phone: maskPii(row.phone, DEPT_PII_FIELDS.phone) ?? null,
    email: maskPii(row.email, DEPT_PII_FIELDS.email) ?? null,
  };
  // 展开泛型 T 后 TypeScript 无法证明仍是 T；字段类型本身未被改变
  return masked as T;
}

/**
 * 递归掩码部门树
 *
 * @param nodes - 部门树节点
 * @returns 掩码后的部门树
 */
export function maskDeptTree(nodes: DeptTreeNode[]): DeptTreeNode[] {
  return nodes.map((node) => ({
    ...maskDeptPii(node),
    children: maskDeptTree(node.children),
  }));
}

/**
 * 对外响应节点
 *
 * 非可见祖先节点只用于维持层级，会移除负责人/电话/邮箱，
 * 因此这些字段在响应类型中是可选的（与 DeptResponseDto 声明一致）。
 */
export type DeptResponseNode = TreeNode<
  Omit<DeptWireRow, DeptPiiField> & Partial<Pick<DeptWireRow, DeptPiiField>>
>;

/** 编译期断言：裁剪后的响应节点仍与 DeptResponseDto 完全一致 */
type _DeptResponseNodeMatchesDto = Expect<
  DtoConforms<DeptResponseNode, DeptResponseDto>
>;

/**
 * 将数据库行转换为线上形态
 *
 * bigint 转字符串、Date 转 ISO 字符串，与 ResponseTransformInterceptor 和
 * JSON 序列化的结果一致；缓存读写因此不需要再做任何类型转换。
 *
 * @param row - DEPT_SELECT 查询结果
 * @returns 线上形态的部门行
 */
export function toDeptWireRow(row: DeptSelectRow): DeptWireRow {
  return {
    ...row,
    deptId: String(row.deptId),
    parentId: String(row.parentId),
    creatorId: row.creatorId === null ? null : String(row.creatorId),
    updaterId: row.updaterId === null ? null : String(row.updaterId),
    createTime: row.createTime.toISOString(),
    updateTime: row.updateTime.toISOString(),
    deletedAt: row.deletedAt === null ? null : row.deletedAt.toISOString(),
  };
}

/**
 * 构建部门树
 *
 * @param rows - DEPT_SELECT 查询结果
 * @returns 线上形态的嵌套部门树
 */
export function toDeptTree(rows: DeptSelectRow[]): DeptTreeNode[] {
  return buildTree(rows.map(toDeptWireRow), "deptId");
}

/** 部门选项查询字段（与 DeptOptionDto 一一对应） */
export const DEPT_OPTION_SELECT = {
  deptId: true,
  deptName: true,
  parentId: true,
} satisfies Prisma.SysDeptSelect;

/** DEPT_OPTION_SELECT 的查询结果 */
export type DeptOptionSelectRow = Prisma.SysDeptGetPayload<{
  select: typeof DEPT_OPTION_SELECT;
}>;

/** 部门选项线上形态（bigint 已转字符串） */
export type DeptOptionWireRow = Serialized<DeptOptionSelectRow>;

/** 部门选项树节点 */
export type DeptOptionTreeNode = TreeNode<DeptOptionWireRow>;

/** 编译期断言：部门选项树节点序列化后必须与 DeptOptionDto 完全一致 */
type _DeptOptionMatchesDto = Expect<
  DtoConforms<DeptOptionTreeNode, DeptOptionDto>
>;

/**
 * 将部门选项行转换为线上形态
 *
 * @param row - DEPT_OPTION_SELECT 查询结果
 * @returns 线上形态的部门选项行
 */
export function toDeptOptionWireRow(
  row: DeptOptionSelectRow,
): DeptOptionWireRow {
  return {
    ...row,
    deptId: String(row.deptId),
    parentId: String(row.parentId),
  };
}

/**
 * 构建部门选项树
 *
 * @param rows - DEPT_OPTION_SELECT 查询结果
 * @returns 线上形态的嵌套部门选项树
 */
export function toDeptOptionTree(
  rows: DeptOptionSelectRow[],
): DeptOptionTreeNode[] {
  return buildTree(rows.map(toDeptOptionWireRow), "deptId");
}

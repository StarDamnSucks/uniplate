/**
 * @file CRUD 通用工具函数
 *
 * 提供 CRUD 操作中通用的 findOrThrow、softRemove 和分页查询模式，
 * 消除各 Service 中重复的代码片段。
 *
 * 采用纯函数+依赖参数模式，不改变现有 DI 结构。
 */

import { NotFoundException } from "@nestjs/common";
import { ERROR_CODES, type ErrorCode } from "@uniplate/contracts";
import {
  getPaginationArgs,
  type PaginationQuery,
  type PaginatedResult,
} from "./pagination";

/**
 * 逻辑删除通用函数
 *
 * 封装 update({ deletedAt }) 的重复模式，
 * 消除各 Service 中重复的 update({ deletedAt: new Date() }) 片段。
 * 注意：存在性校验由调用方通过 findOrThrow 完成。
 * 使用回调函数兼容 Prisma 严格的模型类型。
 *
 * @param updateFn - Prisma model 的 update 调用函数
 * @param where - 查询条件（{ xxxId: id }）
 * @param entityName - 实体名称（用于错误消息）
 * @returns 更新后的实体对象
 * @throws NotFoundException 实体不存在
 *
 * @example
 * ```typescript
 * await softRemove(
 *   (args) => this.prisma.sysDept.update(args),
 *   { deptId: id },
 *   "部门",
 * );
 * ```
 */
export async function softRemove<T, W extends Record<string, unknown>>(
  updateFn: (args: { where: W; data: { deletedAt: Date } }) => Promise<T>,
  where: W,
  _entityName: string,
): Promise<T> {
  return updateFn({
    where,
    data: { deletedAt: new Date() },
  });
}

/**
 * 查找实体，不存在则抛出 NotFoundException
 *
 * @param findUniqueFn - Prisma model 的 findUnique 调用函数
 * @param where - 唯一键条件（如 `{ deptId: id }`）
 * @param entityName - 实体名称（用于错误消息）
 * @param select - 可选字段投影：只取调用方真正需要的列，避免把密码哈希、
 *   刷新令牌哈希等敏感字段读进内存
 * @param errorCode - 不存在时使用的错误码（默认通用 NOT_FOUND），
 *   领域 Service 可传更具体的错误码
 * @returns 实体对象
 * @throws NotFoundException 实体不存在
 *
 * @example
 * ```typescript
 * await findOrThrow(
 *   (args) => this.prisma.sysDept.findUnique(args),
 *   { deptId: id },
 *   "部门",
 *   { deptId: true, deptName: true },
 * );
 * ```
 */
export async function findOrThrow<T, W extends Record<string, unknown>>(
  findUniqueFn: (args: {
    where: W;
    select?: Record<string, boolean>;
  }) => Promise<T | null>,
  where: W,
  entityName: string,
  select?: Record<string, boolean>,
  errorCode: ErrorCode = ERROR_CODES.NOT_FOUND,
): Promise<T> {
  const entity = await findUniqueFn(select ? { where, select } : { where });
  if (!entity) {
    const firstKey = Object.keys(where)[0];
    const firstValue = firstKey === undefined ? "" : where[firstKey];
    throw new NotFoundException({ code: errorCode, message: `${entityName} ${String(firstValue)} 不存在` });
  }
  return entity;
}

/**
 * 通用分页查询
 *
 * 封装 findMany + count 的并行查询模式，返回统一分页格式。
 * findManyFn/countFn 的入参使用 any 以兼容 Prisma 严格的模型类型，
 * 调用方在回调中传递的 Prisma 操作自然具备类型安全。
 *
 * @param findManyFn - Prisma model 的 findMany 调用函数
 * @param countFn - Prisma model 的 count 调用函数
 * @param where - Prisma where 条件
 * @param query - 分页查询参数
 * @param orderBy - 排序条件（可选）
 * @returns 分页查询结果
 *
 * @example
 * ```typescript
 * const result = await paginatedQuery(
 *   (args) => this.prisma.sysRole.findMany(args),
 *   (args) => this.prisma.sysRole.count(args),
 *   where,
 *   query,
 *   { roleSort: "asc" },
 * );
 * ```
 */
export async function paginatedQuery<T, W extends Record<string, unknown>>(
  findManyFn: (args: {
    where: W;
    skip: number;
    take: number;
  }) => Promise<T[]>,
  countFn: (args: { where: W }) => Promise<number>,
  where: W,
  query?: PaginationQuery,
  orderBy?: unknown,
): Promise<PaginatedResult<T>> {
  const { skip, take, pageNum, pageSize } = getPaginationArgs(query);

  // orderBy 在运行时透传给回调，类型上不约束以避免 Prisma 动态排序类型失配
  const findManyArgs = {
    where,
    skip,
    take,
    ...(orderBy !== undefined ? { orderBy } : {}),
  };
  const [rows, total] = await Promise.all([
    findManyFn(findManyArgs),
    countFn({ where }),
  ]);

  return { rows, total, pageNum, pageSize };
}

/**
 * 恢复软删除记录
 *
 * 软删除扩展对显式 `deletedAt` 条件不再注入 `deletedAt: null`，
 * 因此可以通过 `deletedAt: { not: null }` 精确命中已删除行。
 *
 * @param updateManyFn - Prisma model 的 updateMany 调用函数
 * @param where - 目标记录条件（如 `{ userId }`）
 * @returns 实际恢复的记录数（0 表示记录不存在或未删除）
 *
 * 注意：软删期间可能已创建占用同一唯一键的新记录，恢复会抛 P2002；
 * 本函数不吞错，调用方需自行捕获并给出冲突提示。
 *
 * @example
 * ```ts
 * const restored = await restoreSoftDeleted(
 *   (args) => this.prisma.sysUser.updateMany(args),
 *   { userId: id },
 * );
 * ```
 */
export async function restoreSoftDeleted<
  W extends Record<string, unknown>,
>(
  updateManyFn: (args: {
    where: W & { deletedAt: { not: null } };
    data: { deletedAt: null };
  }) => Promise<{ count: number }>,
  where: W,
): Promise<number> {
  const result = await updateManyFn({
    where: { ...where, deletedAt: { not: null } },
    data: { deletedAt: null },
  });
  return result.count;
}

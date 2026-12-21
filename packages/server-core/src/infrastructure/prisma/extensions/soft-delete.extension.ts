/**
 * @file Prisma 软删除扩展
 *
 * 通过 Prisma $extends 为指定模型自动注入软删除逻辑：
 * - 查询操作自动追加 `deletedAt: null`
 * - 更新操作自动追加 `deletedAt: null`（防止更新已删除记录）
 * - 拦截硬删除操作，引导开发者使用软删除
 *
 * 使用方式：
 * ```typescript
 * const extendedClient = baseClient.$extends(softDeleteExtension);
 * ```
 *
 * 注意：Prisma 6 的 $extends 回调参数类型较复杂，此处使用宽松类型与
 * 原始内联实现保持一致，运行时行为通过 Proxy 保证正确性。
 *
 * 注意：关联查询（include/select 嵌套）和 $queryRaw 不经过本扩展，
 * 必须在调用处显式过滤 deletedAt / deleted_at。
 */

import type { PrismaClient } from "@prisma/client";
import { SoftDeleteError } from "../../../common/exceptions/soft-delete.error";

/** Prisma 查询扩展对象类型（用于给通用 $allModels hook 提供上下文类型） */
type PrismaQueryExtension = NonNullable<
  Extract<
    Parameters<PrismaClient["$extends"]>[0],
    { query?: unknown }
  >["query"]
>;

/** 启用软删除的模型列表（关联表如 SysUserRole、日志表如 SysOperationLog 不使用软删除） */
const SOFT_DELETE_MODELS = ["SysUser", "SysRole", "SysMenu", "SysDept"];

/** 判断模型是否启用软删除 */
function isSoftDeleteModel(model: string): boolean {
  return SOFT_DELETE_MODELS.includes(model);
}

/**
 * 向 args.where 注入 deletedAt: null
 *
 * 规则：调用方**显式**筛选 deletedAt 时一律尊重原条件，不再追加
 * `deletedAt: null`。这样恢复流程可以写：
 *
 * ```ts
 * prisma.sysUser.updateMany({
 *   where: { userId, deletedAt: { not: null } },
 *   data: { deletedAt: null },
 * });
 * ```
 *
 * 旧实现会把显式 `deletedAt: { not: null }` AND 上 `deletedAt: null`，
 * 条件恒假，导致软删记录永远无法恢复。嵌套写入的 where 仍由调用方负责。
 */
function injectSoftDelete(rawArgs: unknown): void {
  if (!rawArgs || typeof rawArgs !== "object") return;
  const args = rawArgs as { where?: unknown };
  const where = args.where && typeof args.where === "object" ? args.where : {};
  const whereRecord = where as Record<string, unknown>;

  if (whereRecord["deletedAt"] === undefined) {
    args.where = { ...whereRecord, deletedAt: null };
  }
  // 显式 deletedAt（null / { not: null } / 具体时间）保持原样
}

/**
 * Prisma 客户端扩展：软删除
 *
 * 自动为查询和更新操作追加 deletedAt: null 条件，
 * 并对硬删除操作抛出异常引导使用软删除
 */
export const softDeleteExtension = {
  name: "soft-delete",
  query: {
    $allModels: {
      /** 查询操作：自动追加 deletedAt: null（仅查未删除记录） */
      findMany({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      findFirst({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      findUnique({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      findUniqueOrThrow({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      findFirstOrThrow({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      count({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      aggregate({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      groupBy({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },

      /** 更新操作：自动追加 deletedAt: null，防止更新已删除记录 */
      update({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      updateMany({ args, query, model }) {
        if (isSoftDeleteModel(model)) injectSoftDelete(args);
        return query(args);
      },
      upsert({ args, query, model }) {
        if (isSoftDeleteModel(model)) {
          // upsert 在软删除模型上语义不明确：where 带 deletedAt:null 时
          // 已删记录匹配不到，会走 create；带显式主键会 P2002，不带主键
          // 则被部分唯一索引放行，产生「一死一活」两条同名记录。
          throw new SoftDeleteError(
            `[soft-delete] ${model}.upsert() 语义不明确（可能复活已删除记录或产生重复行）。` +
              "请改用 findFirst + update/create；恢复已删除记录请使用 restoreSoftDeleted()。",
          );
        }
        return query(args);
      },

      /** 删除操作：拦截硬删除，抛出异常引导开发者使用软删除 */
      delete({ args, query, model }) {
        if (isSoftDeleteModel(model)) {
          throw new SoftDeleteError(
            `[soft-delete] ${model}.delete() 已被禁用，请使用 update({ where: ..., data: { deletedAt: new Date() } }) 实现软删除`,
          );
        }
        return query(args);
      },
      deleteMany({ args, query, model }) {
        if (isSoftDeleteModel(model)) {
          throw new SoftDeleteError(
            `[soft-delete] ${model}.deleteMany() 已被禁用，请使用 updateMany({ where: ..., data: { deletedAt: new Date() } }) 实现软删除`,
          );
        }
        return query(args);
      },
    },
  },
} satisfies { name: string; query: PrismaQueryExtension };

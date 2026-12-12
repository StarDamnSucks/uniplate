/**
 * @file Prisma 审计字段扩展
 *
 * 通过 Prisma $extends 自动填充审计字段（creatorId/createTime/updaterId/updateTime）。
 * 从 AsyncLocalStorage（requestContextStore）获取当前登录用户的 ID。
 *
 * 运行时动态检测：通过 Prisma.dmmf 判断模型是否包含审计字段，
 * 有则自动填充，无则跳过。无需手动维护排除列表。
 *
 * 使用方式：
 * ```typescript
 * const extendedClient = baseClient.$extends(auditFieldsExtension);
 * ```
 */

import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { requestContextStore } from "../../../common/request-context";

const logger = new Logger("AuditFieldsExtension");

/** 读取当前请求用户 ID；缺失时记录 debug（cron/内部调用会走到这里） */
function resolveAuditUserId(model: string): string | null {
  const userId = requestContextStore.getStore()?.userId;
  if (userId && Number.isFinite(Number(userId))) return userId;
  logger.debug(`审计字段未填充：${model} 缺少有效请求上下文`);
  return null;
}

/** 审计字段集合 */
const AUDIT_FIELDS = new Set([
  "creatorId",
  "createTime",
  "updaterId",
  "updateTime",
]);

/**
 * 运行时通过 Prisma.dmmf 判断模型实际包含哪些审计字段
 * 仅在模块加载时计算一次，避免每次查询都遍历 DMMF。
 *
 * 必须逐字段判断：只用 some() 判断“是否有任意审计字段”会在模型仅含
 * createTime/updateTime 时错误注入不存在的 creatorId/updaterId。
 */
const auditModelCache = new Map<string, Set<string>>();

function getModelAuditFields(modelName: string): Set<string> {
  const cached = auditModelCache.get(modelName);
  if (cached !== undefined) return cached;

  const model = Prisma.dmmf.datamodel.models.find(
    (m: { name: string }) => m.name === modelName,
  );
  const fields = new Set(
    (model?.fields ?? [])
      .map((f: { name: string }) => f.name)
      .filter((name: string) => AUDIT_FIELDS.has(name)),
  );

  auditModelCache.set(modelName, fields);
  return fields;
}

/**
 * Prisma 客户端扩展：审计字段自动填充
 *
 * - create / createMany：自动填充 creatorId 和 createTime
 * - update / updateMany：自动填充 updaterId 和 updateTime
 * - upsert：创建部分填充 creatorId + createTime，更新部分填充 updaterId + updateTime
 */
export const auditFieldsExtension = {
  name: "audit-fields" as const,
  query: {
    $allModels: {
      async create({ model, args, query }: any) {
        const fields = getModelAuditFields(model);
        if (fields.size === 0) return query(args);
        const userId = resolveAuditUserId(model);
        if (userId) {
          const data = (args.data ?? {}) as Record<string, unknown>;
          args.data = {
            ...data,
            ...(fields.has("creatorId")
              ? { creatorId: (data.creatorId as bigint) ?? BigInt(userId) }
              : {}),
            ...(fields.has("createTime")
              ? { createTime: (data.createTime as Date) ?? new Date() }
              : {}),
          };
        }
        return query(args);
      },

      async createMany({ model, args, query }: any) {
        const fields = getModelAuditFields(model);
        if (fields.size === 0) return query(args);
        const userId = resolveAuditUserId(model);
        if (userId && args.data) {
          // createMany 的 data 允许单对象或数组，统一按数组处理
          const rows = Array.isArray(args.data) ? args.data : [args.data];
          const mapped = rows.map((item: Record<string, unknown>) => ({
            ...item,
            ...(fields.has("creatorId")
              ? { creatorId: item.creatorId ?? BigInt(userId) }
              : {}),
            ...(fields.has("createTime")
              ? { createTime: item.createTime ?? new Date() }
              : {}),
          }));
          args.data = Array.isArray(args.data) ? mapped : mapped[0];
        }
        return query(args);
      },

      async update({ model, args, query }: any) {
        const fields = getModelAuditFields(model);
        if (fields.size === 0) return query(args);
        const userId = resolveAuditUserId(model);
        if (userId) {
          const data = (args.data ?? {}) as Record<string, unknown>;
          args.data = {
            ...data,
            ...(fields.has("updaterId")
              ? { updaterId: data.updaterId ?? BigInt(userId) }
              : {}),
            ...(fields.has("updateTime")
              ? { updateTime: data.updateTime ?? new Date() }
              : {}),
          };
        }
        return query(args);
      },

      async updateMany({ model, args, query }: any) {
        const fields = getModelAuditFields(model);
        if (fields.size === 0) return query(args);
        const userId = resolveAuditUserId(model);
        if (userId) {
          const data = (args.data ?? {}) as Record<string, unknown>;
          args.data = {
            ...data,
            ...(fields.has("updaterId")
              ? { updaterId: data.updaterId ?? BigInt(userId) }
              : {}),
            ...(fields.has("updateTime")
              ? { updateTime: data.updateTime ?? new Date() }
              : {}),
          };
        }
        return query(args);
      },

      async upsert({ model, args, query }: any) {
        const fields = getModelAuditFields(model);
        if (fields.size === 0) return query(args);
        const userId = resolveAuditUserId(model);
        if (userId) {
          const createData = (args.create ?? {}) as Record<string, unknown>;
          const updateData = (args.update ?? {}) as Record<string, unknown>;
          args.create = {
            ...createData,
            ...(fields.has("creatorId")
              ? {
                  creatorId: (createData.creatorId as bigint) ?? BigInt(userId),
                }
              : {}),
            ...(fields.has("createTime")
              ? { createTime: (createData.createTime as Date) ?? new Date() }
              : {}),
          } as typeof args.create;
          args.update = {
            ...updateData,
            ...(fields.has("updaterId")
              ? {
                  updaterId: (updateData.updaterId as bigint) ?? BigInt(userId),
                }
              : {}),
            ...(fields.has("updateTime")
              ? { updateTime: (updateData.updateTime as Date) ?? new Date() }
              : {}),
          } as typeof args.update;
        }
        return query(args);
      },
    },
  },
};

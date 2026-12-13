/**
 * Prisma 数据库服务
 *
 * 封装 PrismaClient 为 NestJS 可注入服务，提供：
 * - 应用启动时自动连接数据库
 * - 应用关闭时优雅断开连接
 * - 通过依赖注入共享单一连接池实例
 * - 自动软删除扩展（查询自动过滤已删除记录）
 * - 自动审计字段填充（creatorId/createTime/updaterId/updateTime）
 *
 * 扩展实现位于：
 * @see src/common/prisma/extensions/soft-delete.extension.ts
 * @see src/common/prisma/extensions/audit-fields.extension.ts
 *
 * 访问方式：
 * - 通过 Proxy 代理，`this.prisma.sysUser.findMany()` 自动走扩展客户端
 * - $connect/$disconnect 等生命周期方法仍指向基类客户端
 *
 * 类型安全：
 * - 直接继承 PrismaClient，新增模型自动获得类型，无需逐一手写 declare
 */

import { Injectable, OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { softDeleteExtension } from "./extensions/soft-delete.extension";
import { auditFieldsExtension } from "./extensions/audit-fields.extension";

/** 只有连接生命周期方法走基类 client，其余（含 $transaction/$queryRaw）全部代理到扩展客户端 */
const LIFECYCLE_METHODS = new Set(["$connect", "$disconnect", "$on"]);

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  /** 扩展后的 Prisma 客户端（软删除 + 审计字段） */
  private readonly extendedClient: PrismaClient;

  constructor() {
    // 任何环境都必须显式配置 DATABASE_URL，禁止回退到硬编码连接串
    if (!process.env.DATABASE_URL) {
      throw new Error("FATAL: DATABASE_URL 必须在环境中设置！");
    }

    // 1. 创建基类客户端（配置连接池参数提升并发能力）
    const dbUrl = new URL(process.env.DATABASE_URL);
    if (!dbUrl.searchParams.has("connection_limit")) {
      dbUrl.searchParams.set(
        "connection_limit",
        process.env.DB_CONNECTION_LIMIT || "20",
      );
    }
    if (!dbUrl.searchParams.has("pool_timeout")) {
      dbUrl.searchParams.set(
        "pool_timeout",
        process.env.DB_POOL_TIMEOUT || "10",
      );
    }
    super({ datasources: { db: { url: dbUrl.toString() } } });

    // 2. 链式应用扩展：软删除 → 审计字段
    // Prisma 6 的 $extends 类型推断有限，as any as PrismaClient 确保运行时 Proxy 代理到正确的扩展客户端
    const withSoftDelete = this.$extends(
      softDeleteExtension,
    ) as any as PrismaClient;
    const withAudit = withSoftDelete.$extends(
      auditFieldsExtension,
    ) as any as PrismaClient;
    this.extendedClient = withAudit;

    // 3. 通过 Proxy 代理：使 `this.prisma.sysUser` 实际访问扩展客户端
    //    同时保留 $connect/$disconnect 等生命周期方法指向基类客户端
    const extended = withAudit;
    return new Proxy(this, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && LIFECYCLE_METHODS.has(prop)) {
          return Reflect.get(target, prop, receiver);
        }
        if (prop in extended) {
          return Reflect.get(extended, prop);
        }
        return Reflect.get(target, prop, receiver);
      },
      getPrototypeOf: () => PrismaService.prototype,
    });
  }

  /** 应用启动时连接数据库 */
  async onModuleInit() {
    await this.extendedClient.$connect();
  }

  /** 应用关闭时断开数据库连接 */
  async onModuleDestroy() {
    await this.extendedClient.$disconnect();
  }
}

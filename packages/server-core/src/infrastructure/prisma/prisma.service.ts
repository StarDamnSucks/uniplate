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

/**
 * 组装 Prisma 连接串：补齐连接池参数与语句超时。
 *
 * `statement_timeout` 通过 libpq 的 `options` 参数在建立连接时下发，
 * 由 PostgreSQL 服务端取消超长语句并释放连接；它作用于每条连接、每条语句，
 * 也覆盖事务内语句。已在连接串中显式配置的值优先，不被覆盖。
 *
 * @param rawUrl - 原始 DATABASE_URL
 * @param env - 环境变量来源（便于测试）
 * @returns 补齐参数后的连接串
 */
export function buildDatabaseUrl(
  rawUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const dbUrl = new URL(rawUrl);
  if (!dbUrl.searchParams.has("connection_limit")) {
    dbUrl.searchParams.set(
      "connection_limit",
      env.DB_CONNECTION_LIMIT || "20",
    );
  }
  if (!dbUrl.searchParams.has("pool_timeout")) {
    dbUrl.searchParams.set("pool_timeout", env.DB_POOL_TIMEOUT || "10");
  }
  // 默认 30s：日志归档、菜单树重建等批量语句也不应无限期占用连接
  const statementTimeout = env.DB_STATEMENT_TIMEOUT_MS || "30000";
  const options = dbUrl.searchParams.get("options");
  if (!options) {
    dbUrl.searchParams.set(
      "options",
      `-c statement_timeout=${statementTimeout}`,
    );
  } else if (!options.includes("statement_timeout")) {
    dbUrl.searchParams.set(
      "options",
      `${options} -c statement_timeout=${statementTimeout}`,
    );
  }
  return dbUrl.toString();
}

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
    super({
      datasources: {
        db: { url: buildDatabaseUrl(process.env.DATABASE_URL) },
      },
    });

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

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

import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
} from "@nestjs/common";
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

/** 慢查询日志默认阈值（毫秒） */
export const DEFAULT_SLOW_QUERY_MS = 200;

/** 慢查询 SQL 在日志中的最大长度，避免超长 IN 列表把日志撑爆 */
export const SLOW_QUERY_MAX_LENGTH = 1000;

/** Prisma query 事件里本模块需要的最小子集（刻意不含 params） */
export interface SlowQueryEvent {
  /** SQL 模板（参数以 $1/$2 占位，不含实际值） */
  query: string;
  /** 引擎侧耗时（毫秒） */
  duration: number;
  /** 数据源名称，通常为 db */
  target: string;
}

/**
 * 解析慢查询阈值。
 *
 * 未设置时默认 {@link DEFAULT_SLOW_QUERY_MS}；非法值回退默认值；
 * 0 表示关闭慢查询日志（同时不再注册 query 事件监听）。
 *
 * @param env - 环境变量来源（便于测试）
 * @returns 阈值毫秒数
 */
export function resolveSlowQueryThreshold(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.DB_SLOW_QUERY_MS;
  if (raw === undefined || raw.trim() === "") return DEFAULT_SLOW_QUERY_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return DEFAULT_SLOW_QUERY_MS;
  return value;
}

/**
 * 创建慢查询事件处理器。
 *
 * 只输出 SQL 模板与耗时，绝不输出 `params`：参数值可能包含口令哈希、
 * Token、个人信息等敏感数据（`$queryRaw` 的 SQL 里也可能有字面量，
 * 因此业务侧不要在原生 SQL 中拼接秘密）。
 *
 * @param thresholdMs - 触发阈值（毫秒）
 * @param onSlowQuery - 命中阈值的回调（收到格式化后的消息与事件）
 * @returns Prisma query 事件监听函数
 */
export function createSlowQueryHandler(
  thresholdMs: number,
  onSlowQuery: (message: string, event: SlowQueryEvent) => void,
): (event: SlowQueryEvent) => void {
  return (event) => {
    if (event.duration < thresholdMs) return;
    const query =
      event.query.length > SLOW_QUERY_MAX_LENGTH
        ? `${event.query.slice(0, SLOW_QUERY_MAX_LENGTH)}…`
        : event.query;
    onSlowQuery(
      `慢查询 ${event.duration}ms（阈值 ${thresholdMs}ms，${event.target}）: ${query}`,
      event,
    );
  };
}

/** 连接池指标快照 */
export interface PrismaPoolMetrics {
  /** 已打开的连接数 */
  open: number;
  /** 使用中的连接数 */
  used: number;
  /** 空闲（可立即分配）的连接数 */
  available: number;
  /** 等待获取连接的查询数 */
  waiting: number;
}

/** `$metrics.json()` 的最小结构（只关心 gauges） */
export interface PrismaMetricsSnapshot {
  gauges?: Array<{ key: string; value: number }>;
}

/**
 * 从 `$metrics.json()` 提取连接池指标。
 *
 * 缺少任一字段时返回 null（预览特性未生效或引擎版本变化），
 * 调用方应保留上一次采样值，而不是把缺失误写成 0。
 *
 * @param snapshot - Prisma 指标快照
 * @returns 连接池快照，字段不全时为 null
 */
export function extractPoolMetrics(
  snapshot: PrismaMetricsSnapshot,
): PrismaPoolMetrics | null {
  const gauges = new Map(
    (snapshot.gauges ?? []).map((gauge) => [gauge.key, gauge.value]),
  );
  const open = gauges.get("prisma_pool_connections_open");
  const used = gauges.get("prisma_pool_connections_busy");
  const available = gauges.get("prisma_pool_connections_idle");
  const waiting = gauges.get("prisma_client_queries_wait");
  if (
    open === undefined ||
    used === undefined ||
    available === undefined ||
    waiting === undefined
  ) {
    return null;
  }
  return { open, used, available, waiting };
}

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  /** 扩展后的 Prisma 客户端（软删除 + 审计字段） */
  private readonly extendedClient: PrismaClient;

  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    // 任何环境都必须显式配置 DATABASE_URL，禁止回退到硬编码连接串
    if (!process.env.DATABASE_URL) {
      throw new Error("FATAL: DATABASE_URL 必须在环境中设置！");
    }

    // 慢查询阈值在构造时固定：0 表示不注册 query 事件，避免无谓的事件序列化
    const slowQueryMs = resolveSlowQueryThreshold();

    // 1. 创建基类客户端（配置连接池参数提升并发能力）
    super({
      datasources: {
        db: { url: buildDatabaseUrl(process.env.DATABASE_URL) },
      },
      ...(slowQueryMs > 0
        ? { log: [{ emit: "event" as const, level: "query" as const }] }
        : {}),
    });

    // 慢查询日志：$on 走基类客户端，日志经 pino 输出
    if (slowQueryMs > 0) {
      const handler = createSlowQueryHandler(slowQueryMs, (message) =>
        this.logger.warn(message),
      );
      (
        this.$on as (
          event: "query",
          listener: (event: SlowQueryEvent) => void,
        ) => void
      )("query", handler);
    }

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

  /**
   * 读取一次连接池指标（供 /metrics 抓取时按需调用）。
   *
   * `$metrics` 需要 `metrics` 预览特性；不可用或读取失败时返回 null，
   * 绝不让指标端点因为数据库异常而失败。
   *
   * @returns 连接池快照或 null
   */
  async getPoolMetrics(): Promise<PrismaPoolMetrics | null> {
    const metrics = (
      this as unknown as {
        $metrics?: { json(): Promise<PrismaMetricsSnapshot> };
      }
    ).$metrics;
    if (typeof metrics?.json !== "function") return null;
    try {
      return extractPoolMetrics(await metrics.json());
    } catch (error) {
      this.logger.warn(
        `读取连接池指标失败：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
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

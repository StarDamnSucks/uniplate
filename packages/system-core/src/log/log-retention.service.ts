/**
 * @file 日志保留策略服务
 *
 * 每天凌晨把超过保留期的操作日志/登录日志分批搬入归档表。
 * 通过 LOG_RETENTION_DAYS 控制在线表保留天数（默认 180）；
 * 显式设置为 0 时不执行。
 */

import { randomUUID } from "node:crypto";
import {
  ConflictException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { CronExpression, SchedulerRegistry } from "@nestjs/schedule";
import { CronJob } from "cron";
import { Prisma } from "@prisma/client";
import { getLogEnv, PrismaService, RedisService } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";

/** 日志归档结果 */
export interface LogCleanupResult {
  /** 移出在线表的操作日志条数 */
  operationLogs: number;
  /** 移出在线表的登录日志条数 */
  loginLogs: number;
  /** 是否达到最大批次上限（可能仍有积压） */
  truncated: boolean;
  /**
   * 是否存在「主键相同但内容不同」而被跳过的行
   *
   * 这类行不会被删除（内容未归档），调用方必须把它当作「部分未完成」处理，
   * 不能只看条数就报告全部成功。
   */
  conflicted: boolean;
}

/** 归档表清理结果 */
export interface LogArchivePurgeResult {
  /** 从操作日志归档表删除的条数 */
  operationLogs: number;
  /** 从登录日志归档表删除的条数 */
  loginLogs: number;
  /** 是否达到最大批次上限（可能仍有积压） */
  truncated: boolean;
}

const DEFAULT_BATCH_SIZE = 5000;
const DEFAULT_MAX_BATCHES = 100;
/** 未配置 LOG_RETENTION_TIMEZONE 时的定时任务时区 */
export const DEFAULT_LOG_RETENTION_TIMEZONE = "Asia/Shanghai";
/**
 * 未配置 LOG_RETENTION_DAYS 时的默认保留天数
 *
 * 默认 0（永不清理）会让在线日志表无限增长；login 日志对未认证请求也会落库，
 * 长时间运行后是纯粹的空间负担。显式设置 LOG_RETENTION_DAYS=0 仍可关闭。
 *
 * 单条删除的保留期下限（sys-log.service）同样以它为准，避免「默认归档 180 天、
 * 单删却只要 7 天」这种口径不一致。
 */
export const DEFAULT_LOG_RETENTION_DAYS = 180;

/**
 * 归档表的默认保留天数
 *
 * 归档表保存的是已移出在线表的日志（含 username、IP、UA），不是永久存储：
 * 没有上限就等于永不删除。默认 365 天，与在线表默认 180 天合计约 18 个月；
 * 显式设置 LOG_ARCHIVE_RETENTION_DAYS=0 可关闭清理。
 */
export const DEFAULT_LOG_ARCHIVE_RETENTION_DAYS = 365;

/**
 * 操作日志归档的内容指纹
 *
 * 必须覆盖归档 INSERT 写入的全部非主键列：只比较部分列时，主键复用
 * （序列回拨 / 恢复重放）且未比较列不同，会被误判为「已归档」而删除在线行。
 * 行构造器 + `IS DISTINCT FROM` 保证 NULL 与 NULL 视为相等。
 * 别名固定为 a（归档表）/ o（在线表），引用处必须使用同一别名。
 */
const OPERATION_LOG_CONTENT_DIFFERS = Prisma.sql`(
  a.business_type, a.request_method, a.request_module, a.request_url,
  a.called_method, a.operator_type, a.user_id, a.username, a.operator_ip,
  a.operator_location, a.dept_id, a.dept_name, a.operation_param,
  a.operation_result, a.status, a.error_stack, a.cost_time, a.operation_time
) IS DISTINCT FROM (
  o.business_type, o.request_method, o.request_module, o.request_url,
  o.called_method, o.operator_type, o.user_id, o.username, o.operator_ip,
  o.operator_location, o.dept_id, o.dept_name, o.operation_param,
  o.operation_result, o.status, o.error_stack, o.cost_time, o.operation_time
)`;

/** 可归档的日志域 */
export type LogDomain = "operation" | "login";

/**
 * 批量清理时可选的日志数据范围
 *
 * 缺省（undefined）表示不限制：定时归档与管理员清理使用。手动清理时由
 * SysLogService 按当前用户的数据权限折算后传入，避免受限账号删掉范围外
 * 的审计日志。
 */
export interface LogArchiveScope {
  /** 操作日志：部门集合（scope 2/3/4）或仅本人（scope 5） */
  operation?: { deptIds?: bigint[]; userId?: bigint };
  /** 登录日志：可见用户名集合 */
  loginUsernames?: string[];
}

/**
 * 操作日志的数据范围 SQL 片段
 *
 * 与列表接口的 Prisma 过滤语义保持一致：部门集合或仅本人（同时出现时取
 * 并集）。空部门集合表示没有可见部门，必须拒绝全部数据而不是退化成不限制。
 * 片段以 AND 开头，表别名固定为 o（在线表）。
 */
function buildOperationScopeSql(scope?: {
  deptIds?: bigint[];
  userId?: bigint;
}): Prisma.Sql {
  if (!scope) return Prisma.empty;
  const conditions: Prisma.Sql[] = [];
  if (scope.userId !== undefined) {
    conditions.push(Prisma.sql`o.user_id = ${scope.userId}`);
  }
  if (scope.deptIds !== undefined) {
    conditions.push(
      scope.deptIds.length > 0
        ? Prisma.sql`o.dept_id IN (${Prisma.join(scope.deptIds)})`
        : Prisma.sql`FALSE`,
    );
  }
  if (conditions.length === 0) return Prisma.empty;
  return Prisma.sql`AND (${Prisma.join(conditions, " OR ")})`;
}

/**
 * 登录日志的数据范围 SQL 片段
 *
 * 登录日志没有 user_id / dept_id，只能按用户名集合过滤；
 * 表别名固定为 l（在线表）。
 */
function buildLoginScopeSql(usernames?: string[]): Prisma.Sql {
  if (usernames === undefined) return Prisma.empty;
  return usernames.length > 0
    ? Prisma.sql`AND l.username IN (${Prisma.join(usernames)})`
    : Prisma.sql`AND FALSE`;
}

/** 单域归档结果 */
interface DomainArchiveResult {
  deleted: number;
  inserted: number;
  truncated: boolean;
  /** 是否存在「主键相同但内容不同」而被跳过的行 */
  conflicted: boolean;
}

/** 单域归档表清理结果 */
interface DomainPurgeResult {
  deleted: number;
  truncated: boolean;
}

@Injectable()
export class LogRetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LogRetentionService.name);

  /** 定时任务在 SchedulerRegistry 中的名字 */
  private static readonly CRON_JOB_NAME = "log-retention";

  /** 单次调度的最大尝试次数（含首次） */
  private static readonly RETRY_MAX_ATTEMPTS = 3;

  /** 重试退避基数：第 N 次重试等待 N × 5 秒 */
  private static readonly RETRY_BASE_DELAY_MS = 5_000;

  /** 归档互斥锁（Redis，多副本共享；TTL 覆盖单轮最大批次耗时） */
  private static readonly LOCK_KEY = "lock:log:retention";
  private static readonly LOCK_TTL_SECONDS = 600;

  /** 应用是否已开始关闭：关闭后不再重试 */
  private stopped = false;

  /** 重试等待（测试可替换，避免真实等待） */
  private sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });

  /** 锁续期间隔：TTL 的 1/3，最短 1 秒 */
  private static renewIntervalMs(ttlSeconds: number): number {
    return Math.max(1000, Math.floor((ttlSeconds * 1000) / 3));
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    // 单测直接实例化时没有调度器；注册定时任务只在应用运行时进行
    @Optional() private readonly schedulerRegistry?: SchedulerRegistry,
  ) {}

  /**
   * 注册每日归档定时任务
   *
   * 不用 `@Cron` 装饰器：装饰器在模块导入时求值，早于 main.ts 的
   * dotenv.config()，读取 process.env 会漏掉 .env 里的时区配置。
   * 改为模块初始化时从校验后的 env 取值并动态注册。
   */
  onModuleInit(): void {
    if (!this.schedulerRegistry) return;
    const timeZone =
      getLogEnv().LOG_RETENTION_TIMEZONE ?? DEFAULT_LOG_RETENTION_TIMEZONE;
    const job = CronJob.from({
      cronTime: CronExpression.EVERY_DAY_AT_3AM,
      onTick: () => this.handleCron(),
      timeZone,
      start: false,
    });
    this.schedulerRegistry.addCronJob(LogRetentionService.CRON_JOB_NAME, job);
    job.start();
  }

  /**
   * 应用关闭时停止并移除定时任务
   *
   * 热重载/测试中若不移除，调度器会继续持有旧实例的 job，
   * 关闭中的服务仍可能在后台触发归档。
   */
  onModuleDestroy(): void {
    this.stopped = true;
    if (!this.schedulerRegistry) return;
    try {
      const job = this.schedulerRegistry.getCronJob(
        LogRetentionService.CRON_JOB_NAME,
      );
      job.stop();
      this.schedulerRegistry.deleteCronJob(LogRetentionService.CRON_JOB_NAME);
    } catch {
      // 任务未注册或已被删除：无需处理
    }
  }

  async handleCron(): Promise<void> {
    const env = getLogEnv();
    const days = env.LOG_RETENTION_DAYS ?? DEFAULT_LOG_RETENTION_DAYS;
    // 0 表示关闭整套自动保留任务（在线归档与归档表清理）
    if (days <= 0) return;

    await this.runWithRetry("定时归档过期日志失败", () =>
      this.cleanup(days),
    );

    // 归档表清理独立执行：在线归档失败不应阻止已过期的归档数据被清除
    const archiveDays =
      env.LOG_ARCHIVE_RETENTION_DAYS ?? DEFAULT_LOG_ARCHIVE_RETENTION_DAYS;
    if (archiveDays <= 0) return;

    await this.runWithRetry("定时清理归档日志失败", () =>
      this.purgeArchives(archiveDays),
    );
  }

  /**
   * 带有限重试地执行保留任务
   *
   * 每日任务只跑一次，Redis/数据库瞬时故障不应让当天清理直接作废；
   * 重试在当前 tick 内完成，达到上限后记录错误并等待下一次调度。
   *
   * @param failureMessage - 失败日志文案
   * @param task - 要执行的任务
   */
  private async runWithRetry(
    failureMessage: string,
    task: () => Promise<unknown>,
  ): Promise<void> {
    for (
      let attempt = 1;
      attempt <= LogRetentionService.RETRY_MAX_ATTEMPTS;
      attempt++
    ) {
      if (this.stopped) return;
      try {
        await task();
        return;
      } catch (error) {
        this.logger.error(
          failureMessage,
          error instanceof Error ? error.stack : String(error),
        );
        if (attempt === LogRetentionService.RETRY_MAX_ATTEMPTS) return;
        await this.sleep(LogRetentionService.RETRY_BASE_DELAY_MS * attempt);
      }
    }
  }

  async cleanup(retentionDays: number): Promise<LogCleanupResult> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
      throw new Error("retentionDays 必须为大于 0 的数字");
    }

    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return this.archiveBefore(cutoff);
  }

  /**
   * 把早于 cutoff 的在线日志搬入归档表
   *
   * 供定时任务与「批量清理」接口共用：手动清理也必须先归档，
   * 不能绕过 LOG_RETENTION_DAYS 的保留策略直接物理删除。
   *
   * @param cutoff - 归档截止时间（早于该时间的日志被搬移）
   * @param options.domains - 只处理指定域；默认两类都处理（定时任务）
   * @param options.throwOnBusy - 锁被占用时抛 409，而不是静默跳过
   * @param options.scope - 数据范围；缺省表示不限制（定时任务/管理员）
   */
  async archiveBefore(
    cutoff: Date,
    options?: {
      throwOnBusy?: boolean;
      domains?: LogDomain[];
      scope?: LogArchiveScope;
    },
  ): Promise<LogCleanupResult> {
    const domains = new Set<LogDomain>(
      options?.domains ?? ["operation", "login"],
    );
    const operationScopeSql = buildOperationScopeSql(
      options?.scope?.operation,
    );
    const loginScopeSql = buildLoginScopeSql(
      options?.scope?.loginUsernames,
    );

    const env = getLogEnv();
    const batchSize = env.LOG_ARCHIVE_BATCH_SIZE ?? DEFAULT_BATCH_SIZE;
    const maxBatches = env.LOG_ARCHIVE_MAX_BATCHES ?? DEFAULT_MAX_BATCHES;

    // 多副本/定时任务与手动清理可能并发：用 Redis 锁互斥，避免重复扫描
    // 与归档表写入放大。Redis 故障时降级为不加锁（与缓存降级策略一致）。
    const guard = await this.startArchiveLock(
      batchSize,
      maxBatches,
      Boolean(options?.throwOnBusy),
    );
    if (!guard) {
      return {
        operationLogs: 0,
        loginLogs: 0,
        truncated: false,
        conflicted: false,
      };
    }

    try {
      let operations: DomainArchiveResult = {
        deleted: 0,
        inserted: 0,
        truncated: false,
        conflicted: false,
      };
      let logins: DomainArchiveResult = {
        deleted: 0,
        inserted: 0,
        truncated: false,
        conflicted: false,
      };
      let firstError: unknown;

      if (domains.has("operation")) {
        try {
          operations = await this.archiveOperationLogs(
            cutoff,
            batchSize,
            maxBatches,
            operationScopeSql,
          );
        } catch (error) {
          firstError = error;
          this.logger.error(
            "归档操作日志失败，继续尝试登录日志",
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (domains.has("login")) {
        try {
          logins = await this.archiveLoginLogs(
            cutoff,
            batchSize,
            maxBatches,
            loginScopeSql,
          );
        } catch (error) {
          firstError ??= error;
          this.logger.error(
            "归档登录日志失败",
            error instanceof Error ? error.stack : String(error),
          );
        }
      }

      if (firstError) {
        throw firstError;
      }

      this.logger.log(
        `已归档 ${operations.deleted} 条操作日志（写入 ${operations.inserted}）、` +
          `${logins.deleted} 条登录日志（写入 ${logins.inserted}）` +
          `（早于 ${cutoff.toISOString()}）`,
      );

      return {
        operationLogs: operations.deleted,
        loginLogs: logins.deleted,
        truncated: operations.truncated || logins.truncated,
        conflicted: operations.conflicted || logins.conflicted,
      };
    } finally {
      await guard.release();
    }
  }

  /**
   * 清理超过保留期的归档日志
   *
   * 归档表同样含个人数据（username、IP、UA），必须有保留上限；
   * 按 archived_at（实际搬入时间）计算，超期直接物理删除。
   *
   * @param retentionDays - 归档表保留天数（必须大于 0）
   */
  async purgeArchives(retentionDays: number): Promise<LogArchivePurgeResult> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) {
      throw new Error("retentionDays 必须为大于 0 的数字");
    }

    const cutoff = new Date(
      Date.now() - retentionDays * 24 * 60 * 60 * 1000,
    );
    return this.purgeArchiveBefore(cutoff);
  }

  /**
   * 删除 archived_at 早于 cutoff 的归档日志
   *
   * 与归档任务共用同一把锁；分批删除并用 SKIP LOCKED，
   * 避免长事务与并发实例互相阻塞。
   *
   * @param cutoff - 归档截止时间（archived_at 早于该时间的行被删除）
   * @param options.throwOnBusy - 锁被占用时抛 409，而不是静默跳过
   */
  async purgeArchiveBefore(
    cutoff: Date,
    options?: { throwOnBusy?: boolean },
  ): Promise<LogArchivePurgeResult> {
    const env = getLogEnv();
    const batchSize = env.LOG_ARCHIVE_BATCH_SIZE ?? DEFAULT_BATCH_SIZE;
    const maxBatches = env.LOG_ARCHIVE_MAX_BATCHES ?? DEFAULT_MAX_BATCHES;

    const guard = await this.startArchiveLock(
      batchSize,
      maxBatches,
      Boolean(options?.throwOnBusy),
    );
    if (!guard) {
      return { operationLogs: 0, loginLogs: 0, truncated: false };
    }

    try {
      let operation: DomainPurgeResult = { deleted: 0, truncated: false };
      let login: DomainPurgeResult = { deleted: 0, truncated: false };
      let firstError: unknown;

      try {
        operation = await this.purgeArchiveDomain(
          "operation",
          cutoff,
          batchSize,
          maxBatches,
        );
      } catch (error) {
        firstError = error;
        this.logger.error(
          "清理操作日志归档表失败，继续尝试登录日志归档表",
          error instanceof Error ? error.stack : String(error),
        );
      }

      try {
        login = await this.purgeArchiveDomain(
          "login",
          cutoff,
          batchSize,
          maxBatches,
        );
      } catch (error) {
        firstError ??= error;
        this.logger.error(
          "清理登录日志归档表失败",
          error instanceof Error ? error.stack : String(error),
        );
      }

      if (firstError) {
        throw firstError;
      }

      this.logger.log(
        `已清理 ${operation.deleted} 条操作日志归档、` +
          `${login.deleted} 条登录日志归档` +
          `（archived_at 早于 ${cutoff.toISOString()}）`,
      );

      return {
        operationLogs: operation.deleted,
        loginLogs: login.deleted,
        truncated: operation.truncated || login.truncated,
      };
    } finally {
      await guard.release();
    }
  }

  /**
   * 分批清理单域归档表
   *
   * @param domain - 日志域
   * @param cutoff - 归档截止时间
   * @param batchSize - 单批条数
   * @param maxBatches - 单轮最大批次
   */
  private async purgeArchiveDomain(
    domain: LogDomain,
    cutoff: Date,
    batchSize: number,
    maxBatches: number,
  ): Promise<DomainPurgeResult> {
    let deletedTotal = 0;

    for (let batch = 0; batch < maxBatches; batch += 1) {
      const rows =
        domain === "operation"
          ? await this.prisma.$queryRaw<Array<{ deleted: number }>>`
              WITH doomed AS (
                SELECT a.operation_id
                FROM sys_operation_log_archive a
                WHERE a.archived_at < ${cutoff}
                ORDER BY a.archived_at, a.operation_id
                LIMIT ${batchSize}
                FOR UPDATE SKIP LOCKED
              ),
              deleted AS (
                DELETE FROM sys_operation_log_archive a
                USING doomed d
                WHERE a.operation_id = d.operation_id
                RETURNING 1
              )
              SELECT count(*)::int AS deleted FROM deleted
            `
          : await this.prisma.$queryRaw<Array<{ deleted: number }>>`
              WITH doomed AS (
                SELECT a.info_id
                FROM sys_login_info_archive a
                WHERE a.archived_at < ${cutoff}
                ORDER BY a.archived_at, a.info_id
                LIMIT ${batchSize}
                FOR UPDATE SKIP LOCKED
              ),
              deleted AS (
                DELETE FROM sys_login_info_archive a
                USING doomed d
                WHERE a.info_id = d.info_id
                RETURNING 1
              )
              SELECT count(*)::int AS deleted FROM deleted
            `;

      const deleted = Number(rows[0]?.deleted ?? 0);
      deletedTotal += deleted;
      if (deleted < batchSize) {
        return { deleted: deletedTotal, truncated: false };
      }
    }

    this.logger.warn(
      `${domain === "operation" ? "操作日志" : "登录日志"}归档表清理达到最大批次 ` +
        `${maxBatches}，可能仍有积压`,
    );
    return { deleted: deletedTotal, truncated: true };
  }

  /**
   * 单条删除前把该行搬入归档表
   *
   * 与批量清理保持同一策略：先归档再删除，避免持有
   * `monitor:operlog:remove` 的人物理删除历史证据后无法恢复。
   * 单条版复用同一套「内容不同则跳过」判断。
   *
   * @param domain - 日志域
   * @param id - 主键
   * @returns `deleted` 已归档并删除；`conflict` 归档存在但内容不同（拒绝删除）；
   *          `missing` 在线表已无该行（并发归档/重复删除，可视为幂等成功）
   */
  async archiveSingleLog(
    domain: LogDomain,
    id: bigint,
  ): Promise<"deleted" | "conflict" | "missing"> {
    const rows =
      domain === "operation"
        ? await this.prisma.$queryRaw<
            Array<{ deleted: number; online: number; conflicted: number }>
          >`
            WITH candidate AS (
              SELECT o.*
              FROM sys_operation_log o
              WHERE o.operation_id = ${id}
                AND NOT EXISTS (
                  SELECT 1
                  FROM sys_operation_log_archive a
                  WHERE a.operation_id = o.operation_id
                    AND ${OPERATION_LOG_CONTENT_DIFFERS}
                )
            ),
            archived AS (
              INSERT INTO sys_operation_log_archive (
                operation_id, business_type, request_method, request_module,
                request_url, called_method, operator_type, user_id, username,
                operator_ip, operator_location, dept_id, dept_name,
                operation_param, operation_result, status, error_stack,
                cost_time, operation_time
              )
              SELECT
                operation_id, business_type, request_method, request_module,
                request_url, called_method, operator_type, user_id, username,
                operator_ip, operator_location, dept_id, dept_name,
                operation_param, operation_result, status, error_stack,
                cost_time, operation_time
              FROM candidate
              ON CONFLICT (operation_id)
              DO UPDATE SET operation_id = EXCLUDED.operation_id
              RETURNING operation_id
            ),
            deleted AS (
              DELETE FROM sys_operation_log o
              WHERE o.operation_id IN (SELECT operation_id FROM archived)
              RETURNING o.operation_id
            )
            SELECT
              (SELECT count(*) FROM deleted)::int AS deleted,
              (SELECT count(*) FROM sys_operation_log o
                WHERE o.operation_id = ${id})::int AS online,
              (SELECT count(*) FROM sys_operation_log o
                JOIN sys_operation_log_archive a
                  ON a.operation_id = o.operation_id
                WHERE o.operation_id = ${id}
                  AND ${OPERATION_LOG_CONTENT_DIFFERS})::int AS conflicted
          `
        : await this.prisma.$queryRaw<
            Array<{ deleted: number; online: number; conflicted: number }>
          >`
            WITH candidate AS (
              SELECT l.*
              FROM sys_login_info l
              WHERE l.info_id = ${id}
                AND NOT EXISTS (
                  SELECT 1
                  FROM sys_login_info_archive a
                  WHERE a.info_id = l.info_id
                    AND (
                      a.login_time, a.username, a.ip_address, a.login_location,
                      a.browser, a.operation_system, a.status, a.msg
                    ) IS DISTINCT FROM (
                      l.login_time, l.username, l.ip_address, l.login_location,
                      l.browser, l.operation_system, l.status, l.msg
                    )
                )
            ),
            archived AS (
              INSERT INTO sys_login_info_archive (
                info_id, username, ip_address, login_location, browser,
                operation_system, status, msg, login_time
              )
              SELECT
                info_id, username, ip_address, login_location, browser,
                operation_system, status, msg, login_time
              FROM candidate
              ON CONFLICT (info_id)
              DO UPDATE SET info_id = EXCLUDED.info_id
              RETURNING info_id
            ),
            deleted AS (
              DELETE FROM sys_login_info l
              WHERE l.info_id IN (SELECT info_id FROM archived)
              RETURNING l.info_id
            )
            SELECT
              (SELECT count(*) FROM deleted)::int AS deleted,
              (SELECT count(*) FROM sys_login_info l
                WHERE l.info_id = ${id})::int AS online,
              (SELECT count(*) FROM sys_login_info l
                JOIN sys_login_info_archive a ON a.info_id = l.info_id
                WHERE l.info_id = ${id}
                  AND (
                    a.login_time, a.username, a.ip_address, a.login_location,
                    a.browser, a.operation_system, a.status, a.msg
                  ) IS DISTINCT FROM (
                    l.login_time, l.username, l.ip_address, l.login_location,
                    l.browser, l.operation_system, l.status, l.msg
                  ))::int AS conflicted
          `;

    const row = rows[0];
    if (Number(row?.deleted ?? 0) > 0) return "deleted";
    if (Number(row?.conflicted ?? 0) > 0) return "conflict";
    // 在线行已不存在：定时归档/并发删除抢先执行，删除目标已达成
    if (Number(row?.online ?? 0) === 0) return "missing";
    // 兜底：既没删掉也没检测到冲突，保守拒绝删除
    return "conflict";
  }

  /**
   * 获取归档互斥锁并启动续期
   *
   * 归档与归档表清理共用同一把锁：两者都读写归档表，串行执行避免
   * 并发扫描与写入放大。
   *
   * @param batchSize - 单批条数（用于估算锁 TTL）
   * @param maxBatches - 单轮最大批次（用于估算锁 TTL）
   * @param throwOnBusy - 锁被占用时抛 409，而不是静默跳过
   * @returns 成功时返回 `release`；按策略跳过时返回 null
   */
  private async startArchiveLock(
    batchSize: number,
    maxBatches: number,
    throwOnBusy: boolean,
  ): Promise<{ release: () => Promise<void> } | null> {
    // 锁 TTL 按单轮最大批量估算，避免极端配置下锁提前过期导致双实例并发。
    const lockTtlSeconds = Math.min(
      3600,
      Math.max(
        LogRetentionService.LOCK_TTL_SECONDS,
        Math.ceil((batchSize * maxBatches) / 1000),
      ),
    );
    const lock = await this.acquireLock(lockTtlSeconds);
    if (!lock) {
      if (throwOnBusy) {
        throw new ConflictException({ code: ERROR_CODES.LOG_CONFLICT, message: "日志归档任务正在运行，请稍后重试" });
      }
      this.logger.warn("日志归档任务已在运行，跳过本次执行");
      return null;
    }

    // Redis 不可用时默认仍降级执行（归档幂等，不能因缓存故障停掉保留策略）；
    // 多实例部署可设 LOG_ARCHIVE_REQUIRE_LOCK=true，宁可不归档也不要并发重复扫描。
    if (!lock.owner && getLogEnv().LOG_ARCHIVE_REQUIRE_LOCK === "true") {
      if (throwOnBusy) {
        throw new ConflictException({ code: ERROR_CODES.LOG_CONFLICT, message: "日志归档锁不可用，请稍后重试" });
      }
      this.logger.warn(
        "Redis 不可用且 LOG_ARCHIVE_REQUIRE_LOCK=true，跳过本次执行",
      );
      return null;
    }

    // 大批量归档可能超过锁 TTL：定期续期，避免锁过期后另一个实例并发归档
    const renewTimer: ReturnType<typeof setInterval> | undefined = lock.owner
      ? setInterval(
          () => void this.renewLock(lock.owner, lockTtlSeconds),
          LogRetentionService.renewIntervalMs(lockTtlSeconds),
        )
      : undefined;
    renewTimer?.unref?.();

    return {
      release: async () => {
        if (renewTimer) clearInterval(renewTimer);
        await this.releaseLock(lock.owner);
      },
    };
  }

  /**
   * 获取归档互斥锁
   *
   * @returns 成功时返回持有者标识；被其他实例持有时返回 null；
   *          Redis 不可用时返回空 owner（降级为不加锁执行）。
   */
  private async acquireLock(
    ttlSeconds: number = LogRetentionService.LOCK_TTL_SECONDS,
  ): Promise<{ owner: string } | null> {
    const owner = randomUUID();
    try {
      const result = await this.redis
        .getClient()
        .set(LogRetentionService.LOCK_KEY, owner, "EX", ttlSeconds, "NX");
      return result === "OK" ? { owner } : null;
    } catch (error) {
      this.logger.warn(
        `归档锁获取失败，降级为不加锁执行: ${(error as Error).message}`,
      );
      return { owner: "" };
    }
  }

  /** 释放归档锁（仅当仍由本实例持有时删除，避免误删他人锁） */
  private async releaseLock(owner: string): Promise<void> {
    if (!owner) return;
    try {
      await this.redis.getClient().eval(
        `if redis.call('GET', KEYS[1]) == ARGV[1] then
           return redis.call('DEL', KEYS[1])
         else
           return 0
         end`,
        1,
        LogRetentionService.LOCK_KEY,
        owner,
      );
    } catch {
      // 锁会在 TTL 后自动释放
    }
  }

  /**
   * 续期归档锁（仅当仍由本实例持有时）
   *
   * 大批量归档耗时可能超过锁 TTL；不续期会让锁提前过期，
   * 另一个实例就可能同时归档。续期失败只记录日志，不中断归档。
   */
  private async renewLock(owner: string, ttlSeconds: number): Promise<void> {
    if (!owner) return;
    try {
      const renewed = await this.redis.getClient().eval(
        `if redis.call('GET', KEYS[1]) == ARGV[1] then
           return redis.call('EXPIRE', KEYS[1], ARGV[2])
         else
           return 0
         end`,
        1,
        LogRetentionService.LOCK_KEY,
        owner,
        ttlSeconds,
      );
      if (Number(renewed) === 0) {
        this.logger.warn("归档锁已丢失（可能已过期），本实例仍在归档");
      }
    } catch (error) {
      this.logger.warn(`归档锁续期失败: ${(error as Error).message}`);
    }
  }

  /**
   * 探测是否仍有未归档的操作日志
   *
   * `SKIP LOCKED` 会跳过其他事务持有的行，使本批不足 batchSize；
   * 此时必须再确认是否真的有积压，避免把 truncated 误报为 false。
   */
  private async hasPendingOperationLogs(
    cutoff: Date,
    scopeSql: Prisma.Sql = Prisma.empty,
  ): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ pending: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM sys_operation_log o
        WHERE o.operation_time < ${cutoff}
          ${scopeSql}
          AND NOT EXISTS (
            SELECT 1
            FROM sys_operation_log_archive a
            WHERE a.operation_id = o.operation_id
              AND ${OPERATION_LOG_CONTENT_DIFFERS}
          )
        LIMIT 1
      ) AS pending
    `;
    return Boolean(rows[0]?.pending);
  }

  /** 探测是否仍有未归档的登录日志 */
  private async hasPendingLoginLogs(
    cutoff: Date,
    scopeSql: Prisma.Sql = Prisma.empty,
  ): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<Array<{ pending: boolean }>>`
      SELECT EXISTS (
        SELECT 1
        FROM sys_login_info l
        WHERE l.login_time < ${cutoff}
          ${scopeSql}
          AND NOT EXISTS (
            SELECT 1
            FROM sys_login_info_archive a
            WHERE a.info_id = l.info_id
              AND (
                a.login_time, a.username, a.ip_address, a.login_location,
                a.browser, a.operation_system, a.status, a.msg
              ) IS DISTINCT FROM (
                l.login_time, l.username, l.ip_address, l.login_location,
                l.browser, l.operation_system, l.status, l.msg
              )
          )
        LIMIT 1
      ) AS pending
    `;
    return Boolean(rows[0]?.pending);
  }

  private async archiveOperationLogs(
    cutoff: Date,
    batchSize: number,
    maxBatches: number,
    scopeSql: Prisma.Sql = Prisma.empty,
  ): Promise<DomainArchiveResult> {
    let deletedTotal = 0;
    let insertedTotal = 0;
    let exhausted = false;
    let conflicted = false;

    for (let batch = 0; batch < maxBatches; batch += 1) {
      // 主键冲突检查只在本轮第一批执行，避免每批都全表探测
      const conflictCte =
        batch === 0
          ? Prisma.sql`,
        conflicted AS (
          -- 主键相同但内容不同：可能是序列回拨/恢复重放。
          -- 不能删除（内容未归档），也不能反复选中（会永久卡住队列），
          -- 这里只做探测并在本轮结束时告警。
          SELECT 1
          FROM sys_operation_log o
          INNER JOIN sys_operation_log_archive a
            ON a.operation_id = o.operation_id
          WHERE o.operation_time < ${cutoff}
            AND ${OPERATION_LOG_CONTENT_DIFFERS}
            ${scopeSql}
          LIMIT 1
        )`
          : Prisma.empty;
      const conflictCount =
        batch === 0
          ? Prisma.sql`,
          (SELECT count(*) FROM conflicted)::int AS conflicted`
          : Prisma.sql`,
          0::int AS conflicted`;

      const rows = await this.prisma.$queryRaw<
        Array<{ deleted: number; inserted: number; conflicted: number }>
      >`
        WITH candidates AS (
          SELECT
            o.operation_id, o.business_type, o.request_method, o.request_module,
            o.request_url, o.called_method, o.operator_type, o.user_id, o.username,
            o.operator_ip, o.operator_location, o.dept_id, o.dept_name,
            o.operation_param, o.operation_result, o.status, o.error_stack,
            o.cost_time, o.operation_time
          FROM sys_operation_log o
          WHERE o.operation_time < ${cutoff}
            ${scopeSql}
            AND NOT EXISTS (
              SELECT 1
              FROM sys_operation_log_archive a
              WHERE a.operation_id = o.operation_id
                AND ${OPERATION_LOG_CONTENT_DIFFERS}
            )
          ORDER BY o.operation_time, o.operation_id
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        ),
        archived AS (
          -- 只按主键归档本批候选。ON CONFLICT DO UPDATE 让“上次已归档
          -- 但删除失败”的行也能返回并删除；内容不同的行已在 candidates
          -- 中被排除，不会被误删。
          INSERT INTO sys_operation_log_archive (
            operation_id, business_type, request_method, request_module,
            request_url, called_method, operator_type, user_id, username,
            operator_ip, operator_location, dept_id, dept_name,
            operation_param, operation_result, status, error_stack,
            cost_time, operation_time
          )
          SELECT
            operation_id, business_type, request_method, request_module,
            request_url, called_method, operator_type, user_id, username,
            operator_ip, operator_location, dept_id, dept_name,
            operation_param, operation_result, status, error_stack,
            cost_time, operation_time
          FROM candidates
          ON CONFLICT (operation_id)
          DO UPDATE SET operation_id = EXCLUDED.operation_id
          RETURNING operation_id
        ),
        deleted AS (
          -- 只删除本批已确认写入归档（或此前已归档）的行，
          -- 不再用非唯一内容指纹 UNION 删除。
          DELETE FROM sys_operation_log o
          WHERE o.operation_id IN (SELECT operation_id FROM archived)
          RETURNING o.operation_id
        )${conflictCte}
        SELECT
          (SELECT count(*) FROM deleted)::int AS deleted,
          (SELECT count(*) FROM archived)::int AS inserted${conflictCount}
      `;

      const deleted = Number(rows[0]?.deleted ?? 0);
      const inserted = Number(rows[0]?.inserted ?? 0);
      if (Number(rows[0]?.conflicted ?? 0) > 0) {
        conflicted = true;
      }
      deletedTotal += deleted;
      insertedTotal += inserted;
      if (deleted < batchSize) {
        // 本批不足 batchSize 可能是「真的没有更多」或「其余行被并发事务锁住
        // 被 SKIP LOCKED 跳过」；探测一次剩余候选，避免误报已耗尽。
        const pending = await this.hasPendingOperationLogs(
          cutoff,
          scopeSql,
        );
        exhausted = !pending;
        if (pending) {
          this.logger.warn(
            `操作日志第 ${batch + 1} 批仅归档 ${deleted} 条，仍有积压` +
              "（可能被并发事务锁定），将在下次运行继续",
          );
        }
        break;
      }
    }

    if (conflicted) {
      try {
        await this.redis.getClient().incr("metrics:log:archive:conflict");
      } catch {
        // 指标写入失败不影响归档
      }
      this.logger.warn(
        "操作日志存在主键与归档相同但内容不同的记录，已跳过且未删除；" +
          "请检查序列回拨或恢复重放",
      );
    }

    if (!exhausted) {
      this.logger.warn(`操作日志归档达到最大批次 ${maxBatches}，可能仍有积压`);
    }

    return {
      deleted: deletedTotal,
      inserted: insertedTotal,
      truncated: !exhausted,
      conflicted,
    };
  }

  private async archiveLoginLogs(
    cutoff: Date,
    batchSize: number,
    maxBatches: number,
    scopeSql: Prisma.Sql = Prisma.empty,
  ): Promise<DomainArchiveResult> {
    let deletedTotal = 0;
    let insertedTotal = 0;
    let exhausted = false;
    let conflicted = false;

    for (let batch = 0; batch < maxBatches; batch += 1) {
      const conflictCte =
        batch === 0
          ? Prisma.sql`,
        conflicted AS (
          -- 与操作日志口径一致：不限时间窗口，否则超过 30 天的永久冲突
          -- 永远探测不到，hasPendingLoginLogs 恒为 true → 每轮都误报
          -- 「达到最大批次」。
          SELECT 1
          FROM sys_login_info l
          INNER JOIN sys_login_info_archive a
            ON a.info_id = l.info_id
          WHERE l.login_time < ${cutoff}
            AND (
              a.login_time, a.username, a.ip_address, a.login_location,
              a.browser, a.operation_system, a.status, a.msg
            ) IS DISTINCT FROM (
              l.login_time, l.username, l.ip_address, l.login_location,
              l.browser, l.operation_system, l.status, l.msg
            )
            ${scopeSql}
          LIMIT 1
        )`
          : Prisma.empty;
      const conflictCount =
        batch === 0
          ? Prisma.sql`,
          (SELECT count(*) FROM conflicted)::int AS conflicted`
          : Prisma.sql`,
          0::int AS conflicted`;

      const rows = await this.prisma.$queryRaw<
        Array<{ deleted: number; inserted: number; conflicted: number }>
      >`
        WITH candidates AS (
          SELECT
            l.info_id, l.username, l.ip_address, l.login_location, l.browser,
            l.operation_system, l.status, l.msg, l.login_time
          FROM sys_login_info l
          WHERE l.login_time < ${cutoff}
            ${scopeSql}
            AND NOT EXISTS (
              SELECT 1
              FROM sys_login_info_archive a
              WHERE a.info_id = l.info_id
                AND (
                  a.login_time, a.username, a.ip_address, a.login_location,
                  a.browser, a.operation_system, a.status, a.msg
                ) IS DISTINCT FROM (
                  l.login_time, l.username, l.ip_address, l.login_location,
                  l.browser, l.operation_system, l.status, l.msg
                )
            )
          ORDER BY l.login_time, l.info_id
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        ),
        archived AS (
          INSERT INTO sys_login_info_archive (
            info_id, username, ip_address, login_location, browser,
            operation_system, status, msg, login_time
          )
          SELECT
            info_id, username, ip_address, login_location, browser,
            operation_system, status, msg, login_time
          FROM candidates
          ON CONFLICT (info_id)
          DO UPDATE SET info_id = EXCLUDED.info_id
          RETURNING info_id
        ),
        deleted AS (
          DELETE FROM sys_login_info l
          WHERE l.info_id IN (SELECT info_id FROM archived)
          RETURNING l.info_id
        )${conflictCte}
        SELECT
          (SELECT count(*) FROM deleted)::int AS deleted,
          (SELECT count(*) FROM archived)::int AS inserted${conflictCount}
      `;

      const deleted = Number(rows[0]?.deleted ?? 0);
      const inserted = Number(rows[0]?.inserted ?? 0);
      if (Number(rows[0]?.conflicted ?? 0) > 0) {
        conflicted = true;
      }
      deletedTotal += deleted;
      insertedTotal += inserted;
      if (deleted < batchSize) {
        const pending = await this.hasPendingLoginLogs(cutoff, scopeSql);
        exhausted = !pending;
        if (pending) {
          this.logger.warn(
            `登录日志第 ${batch + 1} 批仅归档 ${deleted} 条，仍有积压` +
              "（可能被并发事务锁定），将在下次运行继续",
          );
        }
        break;
      }
    }

    if (conflicted) {
      try {
        await this.redis.getClient().incr("metrics:log:archive:conflict");
      } catch {
        // 指标写入失败不影响归档
      }
      this.logger.warn(
        "登录日志存在主键与归档相同但内容不同的记录，已跳过且未删除；" +
          "请检查序列回拨或恢复重放",
      );
    }

    if (!exhausted) {
      this.logger.warn(`登录日志归档达到最大批次 ${maxBatches}，可能仍有积压`);
    }

    return {
      deleted: deletedTotal,
      inserted: insertedTotal,
      truncated: !exhausted,
      conflicted,
    };
  }
}

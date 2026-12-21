/**
 * @file 日志归档仓储
 *
 * 集中承载操作日志/登录日志的归档与归档表清理原生 SQL。归档语义全部在
 * 这里：先写入归档表、确认写入后再删除在线行、主键相同但内容不同则跳过。
 * 服务层只负责编排、加锁与指标，不再直接拼接 SQL。
 */

import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";

import type {
  DomainArchiveResult,
  DomainPurgeResult,
  LogArchiveBatchProgress,
  LogArchiveScope,
  LogDomain,
} from "./log-retention.types";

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

/**
 * 登录日志归档的内容指纹
 *
 * 与归档 INSERT 的非主键列保持一致；别名固定为 a（归档表）/ l（在线表）。
 */
const LOGIN_LOG_CONTENT_DIFFERS = Prisma.sql`(
  a.user_id, a.login_time, a.username, a.ip_address, a.login_location,
  a.browser, a.operation_system, a.status, a.msg
) IS DISTINCT FROM (
  l.user_id, l.login_time, l.username, l.ip_address, l.login_location,
  l.browser, l.operation_system, l.status, l.msg
)`;

/** 日志域的中文标签（告警文案统一口径） */
function domainLabel(domain: LogDomain): string {
  return domain === "operation" ? "操作日志" : "登录日志";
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
 * - 仅本人沿用用户名过滤（单值参数）；
 * - 部门范围用 user_id 子查询关联 sys_user 的当前部门，不再把部门全员
 *   用户名拼进 IN 列表，参数个数只与可见部门数相关；
 * - 空部门集合表示无可见数据，必须拒绝全部日志而不是退化为不限制。
 *
 * 表别名固定为 l（在线表）。
 */
function buildLoginScopeSql(scope?: LogArchiveScope["login"]): Prisma.Sql {
  if (!scope) return Prisma.empty;
  const conditions: Prisma.Sql[] = [];
  if (scope.username !== undefined) {
    conditions.push(Prisma.sql`l.username = ${scope.username}`);
  }
  if (scope.deptIds !== undefined) {
    conditions.push(
      scope.deptIds.length > 0
        ? Prisma.sql`l.user_id IN (
            SELECT u.user_id
            FROM sys_user u
            WHERE u.deleted_at IS NULL
              AND u.dept_id IN (${Prisma.join(scope.deptIds)})
          )`
        : Prisma.sql`FALSE`,
    );
  }
  if (conditions.length === 0) return Prisma.empty;
  return Prisma.sql`AND (${Prisma.join(conditions, " OR ")})`;
}

/** 单批归档 SQL 的返回行 */
interface ArchiveBatchRow {
  deleted: number;
  inserted: number;
  conflicted: number;
}

export class LogArchiveRepository {
  private readonly logger = new Logger(LogArchiveRepository.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 分批归档早于 cutoff 的操作日志
   *
   * @param cutoff - 归档截止时间
   * @param batchSize - 单批条数
   * @param maxBatches - 单轮最大批次
   * @param scope - 数据范围（部门集合或仅本人）
   * @param onBatch - 每批归档完成后的进度回调（累计值）
   */
  async archiveOperationLogs(
    cutoff: Date,
    batchSize: number,
    maxBatches: number,
    scope?: LogArchiveScope["operation"],
    onBatch?: (progress: LogArchiveBatchProgress) => void,
    shouldStop?: () => boolean,
  ): Promise<DomainArchiveResult> {
    const scopeSql = buildOperationScopeSql(scope);
    return this.runArchiveBatches(
      "operation",
      batchSize,
      maxBatches,
      (batch) => this.archiveOperationBatch(batch, cutoff, batchSize, scopeSql),
      () => this.hasPendingOperationLogs(cutoff, scopeSql),
      onBatch,
      shouldStop,
    );
  }

  /**
   * 分批归档早于 cutoff 的登录日志
   *
   * @param cutoff - 归档截止时间
   * @param batchSize - 单批条数
   * @param maxBatches - 单轮最大批次
   * @param scope - 登录日志数据范围（本人用户名或部门集合）
   * @param onBatch - 每批归档完成后的进度回调（累计值）
   */
  async archiveLoginLogs(
    cutoff: Date,
    batchSize: number,
    maxBatches: number,
    scope?: LogArchiveScope["login"],
    onBatch?: (progress: LogArchiveBatchProgress) => void,
    shouldStop?: () => boolean,
  ): Promise<DomainArchiveResult> {
    const scopeSql = buildLoginScopeSql(scope);
    return this.runArchiveBatches(
      "login",
      batchSize,
      maxBatches,
      (batch) => this.archiveLoginBatch(batch, cutoff, batchSize, scopeSql),
      () => this.hasPendingLoginLogs(cutoff, scopeSql),
      onBatch,
      shouldStop,
    );
  }

  /**
   * 分批清理单域归档表
   *
   * @param domain - 日志域
   * @param cutoff - 归档截止时间
   * @param batchSize - 单批条数
   * @param maxBatches - 单轮最大批次
   */
  async purgeArchiveDomain(
    domain: LogDomain,
    cutoff: Date,
    batchSize: number,
    maxBatches: number,
    shouldStop?: () => boolean,
  ): Promise<DomainPurgeResult> {
    let deletedTotal = 0;
    let stoppedEarly = false;

    for (let batch = 0; batch < maxBatches; batch += 1) {
      if (shouldStop?.()) {
        stoppedEarly = true;
        this.logger.warn(
          `${domainLabel(domain)}归档表清理收到停止信号，` +
            `在完成当前批次后提前结束（已清理 ${deletedTotal} 条）`,
        );
        break;
      }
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

    if (!stoppedEarly) {
      this.logger.warn(
        `${domainLabel(domain)}归档表清理达到最大批次 ` +
          `${maxBatches}，可能仍有积压`,
      );
    }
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
                cost_time, operation_time, delivery_key
              )
              SELECT
                operation_id, business_type, request_method, request_module,
                request_url, called_method, operator_type, user_id, username,
                operator_ip, operator_location, dept_id, dept_name,
                operation_param, operation_result, status, error_stack,
                cost_time, operation_time, delivery_key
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
                    AND ${LOGIN_LOG_CONTENT_DIFFERS}
                )
            ),
            archived AS (
              INSERT INTO sys_login_info_archive (
                info_id, username, user_id, ip_address, login_location, browser,
                operation_system, status, msg, login_time
              )
              SELECT
                info_id, username, user_id, ip_address, login_location, browser,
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
                  AND ${LOGIN_LOG_CONTENT_DIFFERS})::int AS conflicted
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
   * 通用分批归档循环
   *
   * 两个日志域的批 SQL 不同，但「批次上限、短批探测、积压告警」的
   * 控制流一致，集中在这里避免两份循环漂移。
   */
  private async runArchiveBatches(
    domain: LogDomain,
    batchSize: number,
    maxBatches: number,
    runBatch: (batch: number) => Promise<ArchiveBatchRow>,
    hasPending: () => Promise<boolean>,
    onBatch?: (progress: LogArchiveBatchProgress) => void,
    shouldStop?: () => boolean,
  ): Promise<DomainArchiveResult> {
    const label = domainLabel(domain);
    let deletedTotal = 0;
    let insertedTotal = 0;
    let exhausted = false;
    let conflicted = false;
    let stoppedEarly = false;

    for (let batch = 0; batch < maxBatches; batch += 1) {
      if (shouldStop?.()) {
        stoppedEarly = true;
        this.logger.warn(
          `${label}归档收到停止信号，在完成当前批次后提前结束` +
            `（已处理 ${deletedTotal} 条）`,
        );
        break;
      }
      const row = await runBatch(batch);
      const deleted = Number(row.deleted ?? 0);
      const inserted = Number(row.inserted ?? 0);
      if (Number(row.conflicted ?? 0) > 0) {
        conflicted = true;
      }
      deletedTotal += deleted;
      insertedTotal += inserted;
      onBatch?.({
        deleted: deletedTotal,
        inserted: insertedTotal,
        batch: batch + 1,
      });
      if (deleted < batchSize) {
        // 本批不足 batchSize 可能是「真的没有更多」或「其余行被并发事务锁住
        // 被 SKIP LOCKED 跳过」；探测一次剩余候选，避免误报已耗尽。
        const pending = await hasPending();
        exhausted = !pending;
        if (pending) {
          this.logger.warn(
            `${label}第 ${batch + 1} 批仅归档 ${deleted} 条，仍有积压` +
              "（可能被并发事务锁定），将在下次运行继续",
          );
        }
        break;
      }
    }

    if (!exhausted && !stoppedEarly) {
      this.logger.warn(`${label}归档达到最大批次 ${maxBatches}，可能仍有积压`);
    }

    return {
      deleted: deletedTotal,
      inserted: insertedTotal,
      truncated: !exhausted || stoppedEarly,
      conflicted,
    };
  }

  /** 执行单批操作日志归档 */
  private async archiveOperationBatch(
    batch: number,
    cutoff: Date,
    batchSize: number,
    scopeSql: Prisma.Sql,
  ): Promise<ArchiveBatchRow> {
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

    const rows = await this.prisma.$queryRaw<ArchiveBatchRow[]>`
      WITH candidates AS (
        SELECT
          o.operation_id, o.business_type, o.request_method, o.request_module,
          o.request_url, o.called_method, o.operator_type, o.user_id, o.username,
          o.operator_ip, o.operator_location, o.dept_id, o.dept_name,
          o.operation_param, o.operation_result, o.status, o.error_stack,
          o.cost_time, o.operation_time, o.delivery_key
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
          cost_time, operation_time, delivery_key
        )
        SELECT
          operation_id, business_type, request_method, request_module,
          request_url, called_method, operator_type, user_id, username,
          operator_ip, operator_location, dept_id, dept_name,
          operation_param, operation_result, status, error_stack,
          cost_time, operation_time, delivery_key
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

    return rows[0] ?? { deleted: 0, inserted: 0, conflicted: 0 };
  }

  /** 执行单批登录日志归档 */
  private async archiveLoginBatch(
    batch: number,
    cutoff: Date,
    batchSize: number,
    scopeSql: Prisma.Sql,
  ): Promise<ArchiveBatchRow> {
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
            AND ${LOGIN_LOG_CONTENT_DIFFERS}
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

    const rows = await this.prisma.$queryRaw<ArchiveBatchRow[]>`
      WITH candidates AS (
        SELECT
          l.info_id, l.username, l.user_id, l.ip_address, l.login_location,
          l.browser, l.operation_system, l.status, l.msg, l.login_time
        FROM sys_login_info l
        WHERE l.login_time < ${cutoff}
          ${scopeSql}
          AND NOT EXISTS (
            SELECT 1
            FROM sys_login_info_archive a
            WHERE a.info_id = l.info_id
              AND ${LOGIN_LOG_CONTENT_DIFFERS}
          )
        ORDER BY l.login_time, l.info_id
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      ),
      archived AS (
        INSERT INTO sys_login_info_archive (
          info_id, username, user_id, ip_address, login_location, browser,
          operation_system, status, msg, login_time
        )
        SELECT
          info_id, username, user_id, ip_address, login_location, browser,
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

    return rows[0] ?? { deleted: 0, inserted: 0, conflicted: 0 };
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
              AND ${LOGIN_LOG_CONTENT_DIFFERS}
          )
        LIMIT 1
      ) AS pending
    `;
    return Boolean(rows[0]?.pending);
  }
}

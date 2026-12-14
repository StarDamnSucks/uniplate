/**
 * @file 日志管理服务
 *
 * 提供操作日志和登录日志的查询与删除业务逻辑。
 * 支持按条件筛选和分页查询。
 *
 * 优化说明（2026-07-15）：
 * - 使用 paginatedTimeQuery（来自 common/utils/pagination.ts）替代私有 queryPaginatedLogs
 * - 使用 findOrThrow 替代手动 findUnique + 抛异常模式
 */

import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from "@nestjs/common";
import { PrismaService } from "@uniplate/server-core";
import { paginatedTimeQuery } from "@uniplate/server-core";
import { buildOrderBy } from "@uniplate/server-core";
import { validateDateParam } from "@uniplate/server-core";
import { findOrThrow } from "@uniplate/server-core";
import { sanitizeErrorText } from "@uniplate/server-core";
import { maskSensitiveFields } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import { ListOperationLogDto } from "./dto/list-operation-log.dto";
import {
  DEFAULT_LOG_RETENTION_DAYS,
  LogRetentionService,
} from "./log-retention.service";
import { ListLoginLogDto } from "./dto/list-login-log.dto";
import {
  buildOperationLogFilters,
  buildLoginLogFilters,
  LOGIN_LOG_SORT_WHITELIST,
  OPERATION_LOG_SORT_WHITELIST,
} from "./dto/log-filter";

/** 列表摘要字段，避免读取 TEXT 大字段 */
export const OPERATION_LOG_SUMMARY_SELECT = {
  operationId: true,
  businessType: true,
  requestMethod: true,
  requestModule: true,
  requestUrl: true,
  calledMethod: true,
  operatorType: true,
  userId: true,
  username: true,
  operatorIp: true,
  operatorLocation: true,
  deptId: true,
  deptName: true,
  status: true,
  costTime: true,
  operationTime: true,
} as const;

/** 单条删除的最小保留期下限（与批量清理一致） */
const MIN_LOG_DELETE_AGE_DAYS = 7;

/**
 * 单条删除实际要求的保留天数
 *
 * 与定时归档共用同一个默认值（未配置时 180 天），避免「默认归档 180 天、
 * 单删却只要 7 天」的口径不一致；配置了更长的保留期时按配置执行。
 */
function resolveMinDeleteAgeDays(): number {
  const raw = process.env.LOG_RETENTION_DAYS?.trim();
  const configured = raw ? Number(raw) : DEFAULT_LOG_RETENTION_DAYS;
  return Number.isFinite(configured) && configured > MIN_LOG_DELETE_AGE_DAYS
    ? configured
    : MIN_LOG_DELETE_AGE_DAYS;
}

/**
 * 校验日志时间已超出保留期
 *
 * 单条物理删除没有归档副本，必须禁止删除保留期内的证据
 * （例如操作者删除当天指向自己的失败记录）。
 */
function assertOutsideRetention(time: Date | null | undefined, label: string) {
  const days = resolveMinDeleteAgeDays();
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  if (!time || time.getTime() > cutoff) {
    throw new BadRequestException({ code: ERROR_CODES.LOG_BAD_REQUEST, message: `只能删除 ${days} 天前的${label}` });
  }
}

/**
 * 日志请求/响应文本的最大展示长度
 *
 * 旧日志可能保存了完整请求体；详情接口读取时统一裁剪，避免一次返回
 * 数十 KB 的 TEXT 字段。
 */
const MAX_LOG_PAYLOAD_LENGTH = 4000;

/**
 * 读取日志参数/结果时再次脱敏
 *
 * 落库时已脱敏，但历史日志可能早于脱敏逻辑上线；这里对 JSON 文本
 * 递归脱敏，非 JSON 文本按错误文本规则清理路径/敏感键。
 */
function sanitizeLogPayload(value: string | null | undefined): string | null {
  if (!value) return value ?? null;
  try {
    const parsed: unknown = JSON.parse(value);
    const masked = JSON.stringify(maskSensitiveFields(parsed));
    return masked.length > MAX_LOG_PAYLOAD_LENGTH
      ? `${masked.slice(0, MAX_LOG_PAYLOAD_LENGTH)}…`
      : masked;
  } catch {
    return sanitizeErrorText(value, MAX_LOG_PAYLOAD_LENGTH);
  }
}

@Injectable()
export class SysLogService {
  private readonly logger = new Logger(SysLogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly retention: LogRetentionService,
  ) {}

  /**
   * 查询操作日志列表
   *
   * @param query - 查询参数（username, status, businessType, pageNum, pageSize, startTime, endTime）
   * @returns 分页的操作日志列表
   */
  async getOperationLogs(query: ListOperationLogDto) {
    return paginatedTimeQuery(
      (args) =>
        this.prisma.sysOperationLog.findMany({
          ...args,
          select: OPERATION_LOG_SUMMARY_SELECT,
        }),
      (args) => this.prisma.sysOperationLog.count(args),
      { ...buildOperationLogFilters(query) },
      query,
      "operationTime",
      buildOrderBy(
        query,
        OPERATION_LOG_SORT_WHITELIST,
        [{ operationTime: "desc" }, { operationId: "desc" }],
        "operationId",
      ),
    );
  }

  /**
   * 查询操作日志详情
   *
   * 详情接口才返回请求参数、响应结果和错误堆栈。
   *
   * @param id - 日志 ID
   * @returns 完整操作日志
   */
  async getOperationLog(id: bigint) {
    const log = await findOrThrow(
      (args) => this.prisma.sysOperationLog.findUnique(args),
      { operationId: id },
      "操作日志",
    );

    // L17: 落库时已不写堆栈，但 Prisma/PG 的 message 仍可能带表名、
    // 列名、约束名与源码路径，详情接口读取时再脱敏一次
    return {
      ...log,
      operationParam: sanitizeLogPayload(log.operationParam),
      operationResult: sanitizeLogPayload(log.operationResult),
      errorStack: sanitizeErrorText(log.errorStack),
    };
  }

  /**
   * 查询登录日志列表
   *
   * @param query - 查询参数（username, status, pageNum, pageSize, startTime, endTime）
   * @returns 分页的登录日志列表
   */
  async getLoginLogs(query: ListLoginLogDto) {
    return paginatedTimeQuery(
      (args) => this.prisma.sysLoginInfo.findMany(args),
      (args) => this.prisma.sysLoginInfo.count(args),
      { ...buildLoginLogFilters(query) },
      query,
      "loginTime",
      buildOrderBy(
        query,
        LOGIN_LOG_SORT_WHITELIST,
        [{ loginTime: "desc" }, { infoId: "desc" }],
        "infoId",
      ),
    );
  }

  /** 删除操作日志（先归档再物理删除；仅允许超过保留期的记录） */
  async deleteOperationLog(id: bigint) {
    const log = await findOrThrow(
      (args) => this.prisma.sysOperationLog.findUnique(args),
      { operationId: id },
      "操作日志",
    );
    assertOutsideRetention(log.operationTime, "操作日志");
    // 单条删除同样先归档：否则持有 monitor:operlog:remove 的人
    // 可以永久删除历史证据而不留副本，与批量清理策略不一致。
    const outcome = await this.retention.archiveSingleLog("operation", id);
    if (outcome === "conflict") {
      throw new ConflictException({ code: ERROR_CODES.LOG_CONFLICT, message: "该日志与归档副本内容不一致，无法删除；请检查序列回拨或恢复重放" });
    }
    // missing：定时归档/并发删除已抢先移除该行，删除目标已达成，按幂等成功返回
    return { success: true };
  }

  /**
   * 批量清理操作日志
   *
   * @param beforeDate - 清理此日期之前的日志
   * @returns 受影响的记录数
   */
  async batchDeleteOperationLogs(beforeDate: string) {
    const date = validateDateParam(beforeDate, {
      fieldName: "beforeDate",
      minRetentionDays: 7,
    });

    // 与定时归档共用同一条路径：先搬入归档表，再删除在线行。
    // 直接 deleteMany 会绕过 LOG_RETENTION_DAYS，使 7~180 天的审计日志
    // 既不入归档也不进备份，永久不可恢复。
    const result = await this.retention.archiveBefore(date, {
      throwOnBusy: true,
      domains: ["operation"],
    });
    // 主键相同但内容不同的行不会被删除（内容未归档）。返回体保持
    // `{ count }` 以不改动 OpenAPI 契约，但必须留下可告警的明确日志，
    // 避免「部分日志没删掉」被当成全部成功。
    if (result.conflicted) {
      this.logger.error(
        `批量清理操作日志存在主键冲突未归档的记录（早于 ${date.toISOString()}），部分日志未被删除`,
      );
    }
    return { count: result.operationLogs };
  }

  /** 删除登录日志（先归档再物理删除；仅允许超过保留期的记录） */
  async deleteLoginLog(id: bigint) {
    const log = await findOrThrow(
      (args) => this.prisma.sysLoginInfo.findUnique(args),
      { infoId: id },
      "登录日志",
    );
    assertOutsideRetention(log.loginTime, "登录日志");
    const outcome = await this.retention.archiveSingleLog("login", id);
    if (outcome === "conflict") {
      throw new ConflictException({ code: ERROR_CODES.LOG_CONFLICT, message: "该日志与归档副本内容不一致，无法删除；请检查序列回拨或恢复重放" });
    }
    return { success: true };
  }

  /**
   * 批量清理登录日志
   *
   * @param beforeDate - 清理此日期之前的日志
   * @returns 受影响的记录数
   */
  async batchDeleteLoginLogs(beforeDate: string) {
    const date = validateDateParam(beforeDate, {
      fieldName: "beforeDate",
      minRetentionDays: 7,
    });

    // 同操作日志：先归档再删除，避免绕过保留策略
    const result = await this.retention.archiveBefore(date, {
      throwOnBusy: true,
      domains: ["login"],
    });
    if (result.conflicted) {
      this.logger.error(
        `批量清理登录日志存在主键冲突未归档的记录（早于 ${date.toISOString()}），部分日志未被删除`,
      );
    }
    return { count: result.loginLogs };
  }
}

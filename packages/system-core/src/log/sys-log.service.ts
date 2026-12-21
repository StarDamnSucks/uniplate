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
  NotFoundException,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "@uniplate/server-core";
import type { DtoConforms, Expect } from "@uniplate/server-core";
import { paginatedTimeQuery } from "@uniplate/server-core";
import { buildOrderBy } from "@uniplate/server-core";
import { validateDateParam } from "@uniplate/server-core";
import { findOrThrow } from "@uniplate/server-core";
import { sanitizeErrorText } from "@uniplate/server-core";
import { maskPii } from "@uniplate/server-core";
import { maskSensitiveFields } from "@uniplate/server-core";
import { CacheHelper } from "@uniplate/server-core";
import { getLogEnv } from "@uniplate/server-core";
import type { CurrentUser } from "@uniplate/server-core";
import { ERROR_CODES } from "@uniplate/contracts";
import {
  mergeScopeFilter,
  resolveAndApplyDataScope,
  resolveDataScopeFilter,
} from "../rbac/data-scope-resolver";
import { ListOperationLogDto } from "./dto/list-operation-log.dto";
import {
  DEFAULT_LOG_RETENTION_DAYS,
  type LogArchiveScope,
  LogRetentionService,
} from "./log-retention.service";
import { ListLoginLogDto } from "./dto/list-login-log.dto";
import {
  buildOperationLogFilters,
  buildLoginLogFilters,
  LOGIN_LOG_SORT_WHITELIST,
  OPERATION_LOG_SORT_WHITELIST,
} from "./dto/log-filter";
import type {
  LogCleanupTaskAcceptedDto,
  LogCleanupTaskResponseDto,
} from "./dto/log-cleanup-task.dto";
import { LogCleanupTaskService } from "./log-cleanup-task.service";
import type {
  LoginLogResponseDto,
  OperationLogResponseDto,
  OperationLogSummaryDto,
} from "./dto/log-response.dto";
import {
  SensitiveAccessAuditService,
  type SensitiveAccessRequestInfo,
} from "./sensitive-access-audit.service";
import {
  pickSensitiveFields,
  resolveSensitiveFields,
} from "./sensitive-fields";
import type { SensitiveFieldsResponseDto } from "./dto/sensitive-access.dto";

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

/** 详情字段：全部标量列，大字段读取后再脱敏裁剪 */
export const OPERATION_LOG_DETAIL_SELECT = {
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
  operationParam: true,
  operationResult: true,
  status: true,
  errorStack: true,
  costTime: true,
  operationTime: true,
} satisfies Prisma.SysOperationLogSelect;

/** 登录日志字段：显式投影，避免未来新增列自动泄漏到响应 */
export const LOGIN_LOG_SELECT = {
  infoId: true,
  username: true,
  ipAddress: true,
  loginLocation: true,
  browser: true,
  operationSystem: true,
  status: true,
  msg: true,
  loginTime: true,
} satisfies Prisma.SysLoginInfoSelect;

/**
 * 登录日志中需要掩码的 PII 字段
 *
 * 列表只下发掩码 IP；完整值通过带审计的
 * `GET /sys-logs/logins/:id/sensitive` 获取。
 */
export const LOGIN_LOG_PII_FIELDS = {
  ipAddress: "ip",
} as const;

/** 登录日志可显式查看的敏感字段名 */
export const LOGIN_LOG_SENSITIVE_FIELDS = Object.keys(
  LOGIN_LOG_PII_FIELDS,
) as (keyof typeof LOGIN_LOG_PII_FIELDS)[];

type OperationLogSummaryRow = Prisma.SysOperationLogGetPayload<{
  select: typeof OPERATION_LOG_SUMMARY_SELECT;
}>;

/** 编译期断言：列表摘要的序列化结果必须与响应 DTO 一致 */
type _OperationLogSummaryMatchesDto = Expect<
  DtoConforms<OperationLogSummaryRow, OperationLogSummaryDto>
>;

/** 单条删除的最小保留期下限（与批量清理一致） */
const MIN_LOG_DELETE_AGE_DAYS = 7;

/**
 * 单条删除实际要求的保留天数
 *
 * 与定时归档共用同一个默认值（未配置时 180 天），避免「默认归档 180 天、
 * 单删却只要 7 天」的口径不一致；配置了更长的保留期时按配置执行。
 */
function resolveMinDeleteAgeDays(): number {
  const configured =
    getLogEnv().LOG_RETENTION_DAYS ?? DEFAULT_LOG_RETENTION_DAYS;
  return configured > MIN_LOG_DELETE_AGE_DAYS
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
    throw new BadRequestException({
      code: ERROR_CODES.LOG_BAD_REQUEST,
      message: `只能删除 ${days} 天前的${label}`,
    });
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
    private readonly cacheHelper: CacheHelper,
    private readonly cleanupTasks: LogCleanupTaskService,
    private readonly sensitiveAudit: SensitiveAccessAuditService,
  ) {}

  /**
   * 应用操作日志的数据范围过滤
   *
   * 操作日志带 userId / deptId 字段，直接复用用户模块的数据范围规则：
   * scope 2/3/4 按部门过滤，scope 5 按本人过滤。
   */
  private async applyOperationLogDataScope(
    where: Prisma.SysOperationLogWhereInput,
    currentUser: CurrentUser,
  ): Promise<void> {
    await resolveAndApplyDataScope(
      where,
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
  }

  /**
   * 登录日志的数据范围
   *
   * 部门范围通过 sys_login_info.user_id 关联 sys_user 的当前部门在库里过滤，
   * 不再把部门全员用户名查进内存拼 IN 列表；仅本人范围保持原用户名口径。
   * kind=all 表示不限制（管理员或全部数据权限）。
   */
  private async resolveLoginLogScope(
    currentUser: CurrentUser,
  ): Promise<
    | { kind: "all" }
    | { kind: "none" }
    | { kind: "username"; username: string }
    | { kind: "departments"; deptIds: bigint[] }
  > {
    if (currentUser.isAdmin) return { kind: "all" };

    const filter = await resolveDataScopeFilter(
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
    // scope=5（仅本人）：沿用用户名口径，避免改名后把旧用户名的日志带出来
    if (filter.userId !== undefined) {
      return { kind: "username", username: currentUser.username };
    }
    if (filter.deptId !== undefined) {
      if (filter.deptId.in.length === 0) return { kind: "none" };
      return { kind: "departments", deptIds: filter.deptId.in };
    }
    return { kind: "all" };
  }

  /** 应用登录日志的数据范围过滤 */
  private async applyLoginLogDataScope(
    where: Prisma.SysLoginInfoWhereInput,
    currentUser: CurrentUser,
  ): Promise<void> {
    const scope = await this.resolveLoginLogScope(currentUser);
    switch (scope.kind) {
      case "all":
        return;
      case "none":
        // 登录日志模型没有 deptId，用空用户名集合保持 fail-closed
        mergeScopeFilter(where, { username: { in: [] } });
        return;
      case "username":
        mergeScopeFilter(where, { username: { in: [scope.username] } });
        return;
      case "departments":
        mergeScopeFilter(where, {
          user: {
            is: {
              deptId: { in: scope.deptIds },
              // 嵌套关系不走软删除扩展，必须显式排除已删用户
              deletedAt: null,
            },
          },
        });
        return;
    }
  }

  /** 操作日志批量清理的数据范围；undefined 表示不限制 */
  private async resolveOperationArchiveScope(
    currentUser: CurrentUser,
  ): Promise<NonNullable<LogArchiveScope["operation"]> | undefined> {
    if (currentUser.isAdmin) return undefined;
    const filter = await resolveDataScopeFilter(
      currentUser,
      this.cacheHelper,
      this.prisma,
    );
    if (filter.userId !== undefined) return { userId: filter.userId };
    if (filter.deptId !== undefined) return { deptIds: filter.deptId.in };
    return undefined;
  }

  /**
   * 查询操作日志列表
   *
   * @param query - 查询参数（username, status, businessType, pageNum, pageSize, startTime, endTime）
   * @param currentUser - 当前登录用户（用于数据权限过滤）
   * @returns 分页的操作日志列表
   */
  async getOperationLogs(query: ListOperationLogDto, currentUser: CurrentUser) {
    const where: Prisma.SysOperationLogWhereInput = {
      ...buildOperationLogFilters(query),
    };
    await this.applyOperationLogDataScope(where, currentUser);

    return paginatedTimeQuery(
      (args: Prisma.SysOperationLogFindManyArgs) =>
        this.prisma.sysOperationLog.findMany({
          ...args,
          select: OPERATION_LOG_SUMMARY_SELECT,
        }),
      (args: Prisma.SysOperationLogCountArgs) =>
        this.prisma.sysOperationLog.count(args),
      where,
      query,
      "operationTime",
      buildOrderBy(
        query,
        OPERATION_LOG_SORT_WHITELIST,
        [{ operationTime: "desc" }, { operationId: "desc" }],
        "operationId",
      ) as Prisma.SysOperationLogOrderByWithRelationInput[],
    );
  }

  /**
   * 查询操作日志详情
   *
   * 详情接口才返回请求参数、响应结果和错误堆栈。
   *
   * @param id - 日志 ID
   * @param currentUser - 当前登录用户（范围外按不存在处理，避免泄露 ID 是否存在）
   * @returns 完整操作日志
   */
  async getOperationLog(id: bigint, currentUser: CurrentUser) {
    const where: Prisma.SysOperationLogWhereInput = { operationId: id };
    await this.applyOperationLogDataScope(where, currentUser);

    const log = await findOrThrow(
      (args: Prisma.SysOperationLogFindFirstArgs) =>
        this.prisma.sysOperationLog.findFirst(args),
      where,
      "操作日志",
      OPERATION_LOG_DETAIL_SELECT,
      ERROR_CODES.LOG_NOT_FOUND,
    );

    // deliveryKey 是投递内部的幂等键，不属于对外响应字段
    const { deliveryKey: _deliveryKey, ...detail } = log;

    // 落库前已脱敏且不写堆栈；历史数据可能仍是脱敏前的原文，
    // 详情接口读取时再脱敏一次作为兜底
    return {
      ...detail,
      operationParam: sanitizeLogPayload(detail.operationParam),
      operationResult: sanitizeLogPayload(detail.operationResult),
      errorStack: sanitizeErrorText(detail.errorStack),
    };
  }

  /**
   * 查询登录日志列表
   *
   * @param query - 查询参数（username, status, pageNum, pageSize, startTime, endTime）
   * @param currentUser - 当前登录用户（用于数据权限过滤）
   * @returns 分页的登录日志列表
   */
  async getLoginLogs(query: ListLoginLogDto, currentUser: CurrentUser) {
    const where: Prisma.SysLoginInfoWhereInput = {
      ...buildLoginLogFilters(query),
    };
    await this.applyLoginLogDataScope(where, currentUser);

    const page = await paginatedTimeQuery(
      (args: Prisma.SysLoginInfoFindManyArgs) =>
        this.prisma.sysLoginInfo.findMany({
          ...args,
          select: LOGIN_LOG_SELECT,
        }),
      (args: Prisma.SysLoginInfoCountArgs) =>
        this.prisma.sysLoginInfo.count(args),
      where,
      query,
      "loginTime",
      buildOrderBy(
        query,
        LOGIN_LOG_SORT_WHITELIST,
        [{ loginTime: "desc" }, { infoId: "desc" }],
        "infoId",
      ) as Prisma.SysLoginInfoOrderByWithRelationInput[],
    );

    return {
      ...page,
      rows: page.rows.map((row) => ({
        ...row,
        ipAddress:
          maskPii(row.ipAddress, LOGIN_LOG_PII_FIELDS.ipAddress) ?? row.ipAddress,
      })),
    };
  }

  /**
   * 查看登录日志的敏感字段
   *
   * 目标日志必须在当前用户的数据权限范围内（范围外按不存在处理），
   * 读取成功后由服务端写审计，审计失败则不返回明文。
   *
   * @param infoId - 登录日志 ID
   * @param field - 只查看单个字段；省略时返回全部可查看字段
   * @param currentUser - 当前登录用户
   * @param requestInfo - HTTP 请求上下文（写入审计）
   * @returns 字段名 → 明文值
   */
  async revealLoginLogSensitiveFields(
    infoId: bigint,
    field: string | undefined,
    currentUser: CurrentUser,
    requestInfo: SensitiveAccessRequestInfo,
  ): Promise<SensitiveFieldsResponseDto> {
    const where: Prisma.SysLoginInfoWhereInput = { infoId };
    await this.applyLoginLogDataScope(where, currentUser);

    const log = await this.prisma.sysLoginInfo.findFirst({
      where,
      select: { ipAddress: true },
    });
    if (!log) {
      throw new NotFoundException({
        code: ERROR_CODES.LOG_NOT_FOUND,
        message: "登录日志不存在",
      });
    }

    const fields = resolveSensitiveFields(
      field,
      LOGIN_LOG_SENSITIVE_FIELDS,
      ERROR_CODES.LOG_BAD_REQUEST,
    );
    await this.sensitiveAudit.record(
      { scene: "login-log", targetId: String(infoId), fields },
      currentUser,
      requestInfo,
    );
    return { fields: pickSensitiveFields(log, fields) };
  }

  /** 删除操作日志（先归档再物理删除；仅允许超过保留期的记录） */
  async deleteOperationLog(id: bigint, currentUser: CurrentUser) {
    const where: Prisma.SysOperationLogWhereInput = { operationId: id };
    await this.applyOperationLogDataScope(where, currentUser);

    const log = await findOrThrow(
      (args: Prisma.SysOperationLogFindFirstArgs) =>
        this.prisma.sysOperationLog.findFirst(args),
      where,
      "操作日志",
      undefined,
      ERROR_CODES.LOG_NOT_FOUND,
    );
    assertOutsideRetention(log.operationTime, "操作日志");
    // 单条删除同样先归档：否则持有 monitor:operlog:remove 的人
    // 可以永久删除历史证据而不留副本，与批量清理策略不一致。
    const outcome = await this.retention.archiveSingleLog("operation", id);
    if (outcome === "conflict") {
      throw new ConflictException({
        code: ERROR_CODES.LOG_CONFLICT,
        message:
          "该日志与归档副本内容不一致，无法删除；请检查序列回拨或恢复重放",
      });
    }
    // missing：定时归档/并发删除已抢先移除该行，删除目标已达成，按幂等成功返回
    return { success: true };
  }

  /**
   * 批量清理操作日志
   *
   * 只做参数校验与数据范围解析，随后把实际归档/删除提交为后台任务并
   * 立即返回任务 ID，避免请求超时后归档仍在后台继续执行（#146）。
   *
   * @param beforeDate - 清理此日期之前的日志
   * @returns 任务受理响应（任务 ID）
   */
  async batchDeleteOperationLogs(
    beforeDate: string,
    currentUser: CurrentUser,
  ): Promise<LogCleanupTaskAcceptedDto> {
    const date = validateDateParam(beforeDate, {
      fieldName: "beforeDate",
      minRetentionDays: 7,
    });

    const scope = await this.resolveOperationArchiveScope(currentUser);
    // 没有可见部门/用户时直接返回，避免空范围被误当成「不限制」
    const emptyScope =
      scope && scope.userId === undefined && (scope.deptIds?.length ?? 0) === 0;

    return this.cleanupTasks.enqueue({
      domain: "operation",
      userId: currentUser.id,
      execute: async (onProgress) => {
        if (emptyScope) {
          return {
            deleted: 0,
            inserted: 0,
            truncated: false,
            conflicted: false,
          };
        }
        // 与定时归档共用同一条路径：先搬入归档表，再删除在线行。
        // 直接 deleteMany 会绕过 LOG_RETENTION_DAYS，使 7~180 天的审计日志
        // 既不入归档也不进备份，永久不可恢复。
        const result = await this.retention.archiveBefore(date, {
          domains: ["operation"],
          scope: scope ? { operation: scope } : undefined,
          onProgress,
        });
        // 主键相同但内容不同的行不会被删除（内容未归档），必须留下可告警
        // 的明确日志，避免「部分日志没删掉」被当成全部成功。
        if (result.conflicted) {
          this.logger.error(
            `批量清理操作日志存在主键冲突未归档的记录（早于 ${date.toISOString()}），部分日志未被删除`,
          );
        }
        return {
          deleted: result.operationLogs,
          inserted: 0,
          truncated: result.truncated,
          conflicted: result.conflicted,
        };
      },
    });
  }

  /** 删除登录日志（先归档再物理删除；仅允许超过保留期的记录） */
  async deleteLoginLog(id: bigint, currentUser: CurrentUser) {
    const where: Prisma.SysLoginInfoWhereInput = { infoId: id };
    await this.applyLoginLogDataScope(where, currentUser);

    const log = await findOrThrow(
      (args: Prisma.SysLoginInfoFindFirstArgs) =>
        this.prisma.sysLoginInfo.findFirst(args),
      where,
      "登录日志",
      undefined,
      ERROR_CODES.LOG_NOT_FOUND,
    );
    assertOutsideRetention(log.loginTime, "登录日志");
    const outcome = await this.retention.archiveSingleLog("login", id);
    if (outcome === "conflict") {
      throw new ConflictException({
        code: ERROR_CODES.LOG_CONFLICT,
        message:
          "该日志与归档副本内容不一致，无法删除；请检查序列回拨或恢复重放",
      });
    }
    return { success: true };
  }

  /**
   * 批量清理登录日志
   *
   * 与操作日志一致：后台任务执行，入队后立即返回任务 ID。
   *
   * @param beforeDate - 清理此日期之前的日志
   * @returns 任务受理响应（任务 ID）
   */
  async batchDeleteLoginLogs(
    beforeDate: string,
    currentUser: CurrentUser,
  ): Promise<LogCleanupTaskAcceptedDto> {
    const date = validateDateParam(beforeDate, {
      fieldName: "beforeDate",
      minRetentionDays: 7,
    });

    const scope = await this.resolveLoginLogScope(currentUser);
    const emptyScope = scope.kind === "none";
    const archiveScope: LogArchiveScope["login"] | undefined =
      scope.kind === "username"
        ? { username: scope.username }
        : scope.kind === "departments"
          ? { deptIds: scope.deptIds }
          : scope.kind === "none"
            ? { deptIds: [] }
            : undefined;

    return this.cleanupTasks.enqueue({
      domain: "login",
      userId: currentUser.id,
      execute: async (onProgress) => {
        if (emptyScope) {
          return {
            deleted: 0,
            inserted: 0,
            truncated: false,
            conflicted: false,
          };
        }
        // 同操作日志：先归档再删除，避免绕过保留策略
        const result = await this.retention.archiveBefore(date, {
          domains: ["login"],
          scope: archiveScope ? { login: archiveScope } : undefined,
          onProgress,
        });
        if (result.conflicted) {
          this.logger.error(
            `批量清理登录日志存在主键冲突未归档的记录（早于 ${date.toISOString()}），部分日志未被删除`,
          );
        }
        return {
          deleted: result.loginLogs,
          inserted: 0,
          truncated: result.truncated,
          conflicted: result.conflicted,
        };
      },
    });
  }

  /**
   * 查询后台批量清理任务状态
   *
   * 仅发起人本人或管理员可见；任务不存在、已过期或无权查看统一按
   * 不存在处理，避免泄露其他用户的任务 ID。
   *
   * @param taskId - 任务 ID
   * @param currentUser - 当前登录用户
   * @returns 任务状态与进度
   */
  async getCleanupTask(
    taskId: string,
    currentUser: CurrentUser,
  ): Promise<LogCleanupTaskResponseDto> {
    const task = await this.cleanupTasks.getTask(taskId, {
      userId: currentUser.id,
      isAdmin: currentUser.isAdmin,
    });
    if (!task) {
      throw new NotFoundException({
        code: ERROR_CODES.LOG_NOT_FOUND,
        message: "日志清理任务不存在或已过期",
      });
    }
    return task;
  }
}

/** 编译期断言：详情接口的实际返回类型必须与响应 DTO 一致 */
type _OperationLogDetailReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysLogService["getOperationLog"]>>,
    OperationLogResponseDto
  >
>;

/** 编译期断言：登录日志列表的实际行类型必须与响应 DTO 一致 */
type _LoginLogListReturnMatchesDto = Expect<
  DtoConforms<
    Awaited<ReturnType<SysLogService["getLoginLogs"]>>["rows"][number],
    LoginLogResponseDto
  >
>;

import type {
  ListLoginLogQuery,
  ListOperationLogQuery,
  LoginLogListResponse,
  LoginLogResponse,
  LogCleanupTaskAccepted,
  LogCleanupTaskResponse,
  OperationLogListResponse,
  OperationLogResponse,
  SensitiveAccessDto,
  SuccessResponse,
} from "@/types/api";
import api, { transformPaginated, unwrap } from "./api";
import { transformOperationLog, transformLoginLog } from "./transform/index";

/** 操作日志项 */
export type { OperationLog } from "@/types/models";

/** 登录日志项 */
export type { LoginLog } from "@/types/models";

/** 日志批量清理任务（后台异步执行） */
export type LogCleanupTask = LogCleanupTaskResponse;

/** 操作日志查询参数（来自 OpenAPI 契约） */
export type ListOperationLogParams = ListOperationLogQuery;

/** 登录日志查询参数（来自 OpenAPI 契约） */
export type ListLoginLogParams = ListLoginLogQuery;

/** 获取操作日志列表 */
export function getOperationLogs(
  params: ListOperationLogParams,
  signal?: AbortSignal,
) {
  return api
    .get<OperationLogListResponse>("/sys-logs/operations", { params, signal })
    .then(unwrap)
    .then(transformPaginated(transformOperationLog));
}

/** 删除操作日志 */
export function deleteOperationLog(id: string) {
  return api
    .delete<OperationLogResponse>(`/sys-logs/operations/${id}`)
    .then(unwrap);
}

/** 获取操作日志详情 */
export function getOperationLogDetail(id: string, signal?: AbortSignal) {
  return api
    .get<OperationLogResponse>(`/sys-logs/operations/${id}`, { signal })
    .then(unwrap)
    .then(transformOperationLog);
}

/**
 * 将 YYYY-MM-DD 转为本地零点对应的 ISO 时刻。
 *
 * 后端按 ISO 时间解析；直接发送日期字符串会被当作 UTC 零点，
 * 在 UTC+8 下会多删本地当天 0–8 点的日志。
 */
function toLocalMidnightIso(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const parsed = new Date(`${date}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? date : parsed.toISOString();
}

/** 批量清理操作日志 */
export function batchDeleteOperationLogs(beforeDate: string) {
  return api
    .delete<LogCleanupTaskAccepted>("/sys-logs/operations/batch", {
      params: { beforeDate: toLocalMidnightIso(beforeDate) },
    })
    .then(unwrap);
}

/** 查询日志批量清理任务状态与进度 */
export function getLogCleanupTask(taskId: string) {
  return api
    .get<LogCleanupTaskResponse>(
      `/sys-logs/cleanup-tasks/${encodeURIComponent(taskId)}`,
    )
    .then(unwrap);
}

/** 获取登录日志列表 */
export function getLoginLogs(params: ListLoginLogParams, signal?: AbortSignal) {
  return api
    .get<LoginLogListResponse>("/sys-logs/logins", { params, signal })
    .then(unwrap)
    .then(transformPaginated(transformLoginLog));
}

/** 删除登录日志 */
export function deleteLoginLog(id: string) {
  return api.delete<LoginLogResponse>(`/sys-logs/logins/${id}`).then(unwrap);
}

/**
 * 记录敏感信息查看审计
 *
 * 展开手机号、邮箱、IP 等敏感字段前调用；只上报场景、字段名与目标主键，
 * 不上报明文值。
 */
export function recordSensitiveAccess(dto: SensitiveAccessDto) {
  return api
    .post<SuccessResponse>("/sys-logs/sensitive-access", dto)
    .then(unwrap);
}

/** 批量清理登录日志 */
export function batchDeleteLoginLogs(beforeDate: string) {
  return api
    .delete<LogCleanupTaskAccepted>("/sys-logs/logins/batch", {
      params: { beforeDate: toLocalMidnightIso(beforeDate) },
    })
    .then(unwrap);
}

/** 默认清理 30 天前的日志的基准日期字符串（YYYY-MM-DD，按本地时区） */
export function getDefaultCleanupDate(): string {
  const date = new Date();
  date.setDate(date.getDate() - 30);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * 日志清理允许的最晚日期
 *
 * 后端强制至少保留 7 天，日期选择器上限同步为 7 天前，
 * 避免用户选中保留期内日期后必然收到 400。
 */
export function getLogCleanupMaxDate(): string {
  const date = new Date();
  date.setDate(date.getDate() - 7);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

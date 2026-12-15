/**
 * @file 业务错误码
 *
 * 响应体 `code` 字段的取值来源，前后端共用。成功固定为 0；错误码为 5 位：
 *
 * ```text
 *   AABBB
 *   AA   = 域：10 通用、11 认证、12 用户、13 角色、14 菜单、15 部门、16 日志、17 RBAC
 *   BBB  = 域内序号
 * ```
 *
 * 未迁移的异常按 HTTP 状态落入「通用」域（具体映射见 `STATUS_FALLBACK`，
 * 例如 400 → 10001、503 → 10010），保证 `code` 永远是注册表内的值，
 * 而不是裸 HTTP 状态。
 */

/** 错误码注册表 */
export const ERROR_CODES = {
  /** 成功 */
  OK: 0,

  // ── 通用（按 HTTP 状态兜底） ──────────────────────────────
  INTERNAL_ERROR: 10000,
  BAD_REQUEST: 10001,
  UNAUTHORIZED: 10002,
  FORBIDDEN: 10003,
  NOT_FOUND: 10004,
  METHOD_NOT_ALLOWED: 10005,
  CONFLICT: 10006,
  PAYLOAD_TOO_LARGE: 10007,
  UNPROCESSABLE_ENTITY: 10008,
  TOO_MANY_REQUESTS: 10009,
  SERVICE_UNAVAILABLE: 10010,

  // ── 认证 ────────────────────────────────────────────────
  AUTH_INVALID_CREDENTIALS: 11001,
  AUTH_ACCOUNT_LOCKED: 11002,
  AUTH_ACCOUNT_DISABLED: 11003,
  AUTH_TOKEN_INVALID: 11004,
  AUTH_TOKEN_EXPIRED: 11005,
  AUTH_SESSION_REVOKED: 11006,
  AUTH_CSRF_INVALID: 11007,
  AUTH_MUST_CHANGE_PASSWORD: 11008,
  AUTH_FORBIDDEN: 11009,
  AUTH_REFRESH_INVALID: 11010,
  AUTH_PASSWORD_SAME: 11011,
  AUTH_PASSWORD_INCORRECT: 11012,

  // ── 用户 ────────────────────────────────────────────────
  USER_NOT_FOUND: 12001,
  USER_CONFLICT: 12002,
  USER_FORBIDDEN: 12003,
  USER_BAD_REQUEST: 12004,

  // ── 角色 ────────────────────────────────────────────────
  ROLE_NOT_FOUND: 13001,
  ROLE_CONFLICT: 13002,
  ROLE_FORBIDDEN: 13003,
  ROLE_BAD_REQUEST: 13004,

  // ── 菜单 ────────────────────────────────────────────────
  MENU_NOT_FOUND: 14001,
  MENU_CONFLICT: 14002,
  MENU_FORBIDDEN: 14003,
  MENU_BAD_REQUEST: 14004,

  // ── 部门 ────────────────────────────────────────────────
  DEPT_NOT_FOUND: 15001,
  DEPT_CONFLICT: 15002,
  DEPT_FORBIDDEN: 15003,
  DEPT_BAD_REQUEST: 15004,

  // ── 日志 ────────────────────────────────────────────────
  LOG_NOT_FOUND: 16001,
  LOG_CONFLICT: 16002,
  LOG_FORBIDDEN: 16003,
  LOG_BAD_REQUEST: 16004,

  // ── RBAC ────────────────────────────────────────────────
  RBAC_FORBIDDEN: 17001,
  RBAC_BAD_REQUEST: 17002,
} as const;

/** 注册表中任意一个错误码 */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

/** HTTP 状态 → 通用错误码 */
const STATUS_FALLBACK: Record<number, ErrorCode> = {
  400: ERROR_CODES.BAD_REQUEST,
  401: ERROR_CODES.UNAUTHORIZED,
  403: ERROR_CODES.FORBIDDEN,
  404: ERROR_CODES.NOT_FOUND,
  405: ERROR_CODES.METHOD_NOT_ALLOWED,
  409: ERROR_CODES.CONFLICT,
  413: ERROR_CODES.PAYLOAD_TOO_LARGE,
  422: ERROR_CODES.UNPROCESSABLE_ENTITY,
  429: ERROR_CODES.TOO_MANY_REQUESTS,
  503: ERROR_CODES.SERVICE_UNAVAILABLE,
};

/**
 * 把 HTTP 状态映射为通用错误码。
 *
 * 5xx 统一落到 INTERNAL_ERROR，其余未登记状态按 4xx/5xx 归并，
 * 避免出现注册表之外的值。
 *
 * @param status - HTTP 状态码
 */
export function fallbackErrorCode(status: number): ErrorCode {
  const mapped = STATUS_FALLBACK[status];
  if (mapped !== undefined) return mapped;
  if (status >= 500) return ERROR_CODES.INTERNAL_ERROR;
  if (status >= 400) return ERROR_CODES.BAD_REQUEST;
  return ERROR_CODES.INTERNAL_ERROR;
}

/**
 * 判断数值是否为注册表中的错误码（前端可用于类型收窄）。
 *
 * @param value - 待判断的值
 */
export function isErrorCode(value: number): value is ErrorCode {
  // 成功码 0 也在注册表里，但它不是错误码
  return (
    value !== ERROR_CODES.OK &&
    Object.values(ERROR_CODES).includes(value as ErrorCode)
  );
}

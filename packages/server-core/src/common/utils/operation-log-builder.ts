/**
 * @file 操作日志数据构建器
 *
 * 从 OperationLogInterceptor 中提取的日志数据构建逻辑，
 * 将日志 payload 构建与拦截器解耦，降低单个文件行数。
 *
 * 主要职责：
 * - 构建与具体 Prisma 模型解耦的日志 payload
 * - 处理敏感字段脱敏和序列化
 * - HTTP 方法枚举转换
 */

import { randomUUID } from "node:crypto";

import type { OperationLogPayload } from "../interfaces/operation-log-writer";
import {
  maskSensitiveFieldsWithinBudget,
  safeStringify,
} from "./mask-sensitive-field";
import { sanitizeErrorText } from "./sanitize-error-text";

/** 操作日志保存参数 */
export interface SaveLogParams {
  method: string;
  url: string;
  body: Record<string, unknown>;
  user?:
    | {
        id: string;
        username: string;
        deptId?: string;
      }
    | undefined;
  ip?: string;
  startTime: number;
  data?: unknown;
  error?: unknown;
  businessType: number;
  module: string;
  status: number;
  className: string;
  handlerName: string;
  deptName?: string;
  /** 请求耗时（毫秒）；未传时按 startTime 现算 */
  costTime?: number;
  /** 投递幂等键；未传时生成新的 UUID（同一 payload 的重试必须复用同一个值） */
  deliveryKey?: string;
}

/** 错误堆栈最大长度，避免异常信息撑爆日志表 */
const MAX_ERROR_STACK_LENGTH = 4000;
/** requestUrl 对应数据库 VarChar(512) */
const MAX_URL_LENGTH = 512;

/**
 * 操作日志参数/结果在脱敏与序列化前的字符预算
 *
 * 最终落库仍由 safeStringify 截断到 2000 字符。预算留出约 8 倍余量：
 * 常规大 payload 的裁剪发生在第 2000 个输出字符之后，落库前缀与旧链路
 * 逐字节一致；同时脱敏拷贝与 JSON.stringify 的工作量都有上界，
 * 不再与原始 payload 大小成正比。
 */
export const OPERATION_LOG_PAYLOAD_BUDGET = 16 * 1024;

/**
 * 截断超长文本，保留末尾省略号且总长度不超过上限
 *
 * @param value - 原始文本
 * @param max - 最大长度
 */
function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * 对 URL 查询串中的全部参数值打码
 *
 * 操作日志会保存请求 URL，查询串既可能带凭据，也可能带邮箱、手机号、
 * 证件号、用户名等 PII；仅按敏感键清单匹配会漏掉不断新增的业务字段。
 * 因此统一只保留原始参数名、参数顺序与分隔结构，所有参数值替换为 `***`
 * （不重新序列化，避免 `%20` 被改写成 `+` 之类的无意义漂移）。
 *
 * @param url - 原始请求 URL
 * @returns 查询参数值替换为 `***` 的 URL
 */
function maskUrlQuery(url: string): string {
  const queryIndex = url.indexOf("?");
  if (queryIndex === -1) return url;

  const path = url.slice(0, queryIndex);
  const query = url.slice(queryIndex + 1);
  if (!query) return url;

  const masked = query.split("&").map((pair) => {
    const equalsIndex = pair.indexOf("=");
    // 无值参数没有内容可泄露，保持原样；带值参数只保留原始参数名
    if (equalsIndex === -1) return pair;
    return `${pair.slice(0, equalsIndex)}=***`;
  });

  return `${path}?${masked.join("&")}`;
}

/**
 * 序列化并脱敏异常信息
 *
 * 只保留 name/message，不写入 stack：堆栈会暴露项目绝对路径、ORM
 * 查询片段和数据库细节，而操作日志详情对持有 monitor:operlog:list
 * 的角色可见。Prisma/PostgreSQL 的 message 本身也可能包含表名、列名、
 * 约束名、源码路径或敏感键值，因此落库前先统一脱敏再按容量截断，
 * 避免能读库、归档表或死信表的角色看到原文。
 *
 * @param error - 捕获到的异常
 */
function serializeError(error: unknown): string {
  const raw =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : safeStringify(error);
  return truncate(
    sanitizeErrorText(raw, MAX_ERROR_STACK_LENGTH),
    MAX_ERROR_STACK_LENGTH,
  );
}

/** HTTP 方法 → 数字编码映射 */
const METHOD_MAP: Record<string, number> = {
  GET: 0,
  POST: 1,
  PUT: 2,
  DELETE: 3,
  PATCH: 4,
};

/**
 * 将 HTTP 请求方法转换为数字编码
 *
 * @param method - HTTP 方法字符串
 * @returns 数字编码（0-4），未知方法返回 0
 */
export function encodeRequestMethod(method: string): number {
  return METHOD_MAP[method.toUpperCase()] || 0;
}

/**
 * 构建与 Prisma 模型解耦的操作日志 payload
 *
 * 处理敏感字段脱敏、安全序列化，返回可直接写入数据库的数据对象。
 *
 * @param params - 日志参数
 * @returns OperationLogPayload
 */
export function buildOperationLogData(
  params: SaveLogParams,
): OperationLogPayload {
  const {
    method,
    url,
    body,
    user,
    ip,
    data,
    error,
    businessType,
    module,
    status,
    className,
    handlerName,
    deptName,
  } = params;

  // 先按字符预算裁剪再做脱敏拷贝：避免完整复制和序列化 1MB 的请求体
  const maskedBody = maskSensitiveFieldsWithinBudget(
    body,
    OPERATION_LOG_PAYLOAD_BUDGET,
  );

  // 登录等 @Public 接口没有 request.user，回退到请求体中的用户名
  // 从预算内的脱敏副本读取，避免再对原始超长字段做 trim
  const maskedBodyRecord =
    maskedBody !== null &&
    typeof maskedBody === "object" &&
    !Array.isArray(maskedBody)
      ? (maskedBody as Record<string, unknown>)
      : undefined;
  const bodyUsername =
    typeof maskedBodyRecord?.["username"] === "string"
      ? maskedBodyRecord["username"].trim()
      : "";
  const operatorName = user?.username || bodyUsername;

  return {
    deliveryKey: params.deliveryKey ?? randomUUID(),
    businessType,
    requestMethod: encodeRequestMethod(method),
    requestModule: module,
    // 先打码再截断：截断后再处理可能只剩半个敏感值
    requestUrl: truncate(maskUrlQuery(url), MAX_URL_LENGTH),
    calledMethod: `${className}.${handlerName}`,
    operatorType: 1, // 操作员类型（1=后台用户）
    userId: user?.id ? BigInt(user.id) : BigInt(0),
    username: operatorName,
    operatorIp: ip || "",
    operatorLocation: "",
    deptId: user?.deptId ? BigInt(user.deptId) : BigInt(0),
    deptName: deptName || "",
    operationParam: safeStringify(maskedBody),
    // H6: 响应数据同样在预算内脱敏，防止密码哈希、Token 等写入日志
    operationResult: safeStringify(
      maskSensitiveFieldsWithinBudget(data, OPERATION_LOG_PAYLOAD_BUDGET),
    ),
    status,
    errorStack: error ? serializeError(error) : "",
    costTime: params.costTime ?? Math.max(0, Date.now() - params.startTime),
    operationTime: new Date(),
  };
}

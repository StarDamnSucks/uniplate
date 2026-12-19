import type {
  LoginLogResponse,
  OperationLogResponse,
  OperationLogSummary,
} from "@/types/api";
import type {
  TransformedLoginLog,
  TransformedOperationLog,
} from "@/types/models";
import { LOG_STATUS } from "@uniplate/contracts/client";

import { optString, reqString } from "./common";

/** 操作日志转换输入：列表摘要 + 详情接口可选的大字段 */
type OperationLogTransformInput = OperationLogSummary &
  Partial<
    Pick<
      OperationLogResponse,
      "operationParam" | "operationResult" | "errorStack"
    >
  >;

/** 后端 requestMethod 数字编码 → HTTP 方法名 */
const REQUEST_METHOD_LABELS: Record<number, string> = {
  0: "GET",
  1: "POST",
  2: "PUT",
  3: "DELETE",
  4: "PATCH",
};

/** 将数字编码或已是方法名的值统一显示为 GET/POST 等 */
function formatRequestMethod(value: unknown): string {
  if (value == null) return "";
  const methodCode = Number(value);
  const known = REQUEST_METHOD_LABELS[methodCode];
  if (known) return known;
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

/** 后端返回的原始操作日志字段 → TransformedOperationLog */
export function transformOperationLog(
  raw: OperationLogTransformInput,
): TransformedOperationLog {
  return {
    id: raw.operationId != null ? String(raw.operationId) : "",
    title: reqString(raw.requestModule),
    businessType: raw.businessType != null ? Number(raw.businessType) : 0,
    method: reqString(raw.calledMethod),
    requestMethod: formatRequestMethod(raw.requestMethod),
    operatorType: raw.operatorType != null ? Number(raw.operatorType) : 1,
    userId: raw.userId != null ? String(raw.userId) : undefined,
    operName: reqString(raw.username),
    deptId: raw.deptId != null ? String(raw.deptId) : undefined,
    deptName: reqString(raw.deptName),
    operUrl: reqString(raw.requestUrl),
    operIp: reqString(raw.operatorIp),
    operLocation: reqString(raw.operatorLocation),
    operParam: reqString(raw.operationParam),
    jsonResult: reqString(raw.operationResult),
    status: raw.status ?? LOG_STATUS.FAILED,
    errorMsg: optString(raw.errorStack),
    operTime: reqString(raw.operationTime),
    costTime: raw.costTime != null ? Number(raw.costTime) : 0,
  };
}

/** 后端返回的原始登录日志字段 → TransformedLoginLog */
export function transformLoginLog(raw: LoginLogResponse): TransformedLoginLog {
  return {
    id: raw.infoId != null ? String(raw.infoId) : "",
    username: reqString(raw.username),
    ipaddr: reqString(raw.ipAddress),
    loginLocation: reqString(raw.loginLocation),
    browser: reqString(raw.browser),
    os: reqString(raw.operationSystem),
    status: raw.status ?? LOG_STATUS.FAILED,
    msg: reqString(raw.msg),
    loginTime: reqString(raw.loginTime),
  };
}

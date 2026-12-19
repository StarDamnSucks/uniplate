import axios from "axios";

/**
 * 类型守卫：检查对象是否包含字符串类型的 message 字段
 */
function hasMessage(data: unknown): data is { message: string } {
  return (
    data !== null &&
    typeof data === "object" &&
    "message" in data &&
    typeof (data as Record<string, unknown>)["message"] === "string"
  );
}

/** 后端 4xx message 的最大展示长度，避免内部细节/超长文本原样回显 */
const MAX_ERROR_MESSAGE_LENGTH = 200;

/** 截断并兜底错误消息 */
function normalizeMessage(message: string, fallback: string): string {
  const trimmed = message.trim();
  if (!trimmed) return fallback;
  return trimmed.length > MAX_ERROR_MESSAGE_LENGTH
    ? `${trimmed.slice(0, MAX_ERROR_MESSAGE_LENGTH)}…`
    : trimmed;
}

/**
 * 从 API 错误中提取用户友好的错误消息
 */
export function getErrorMessage(
  error: unknown,
  fallback = "操作失败，请重试",
): string {
  if (axios.isAxiosError<unknown>(error)) {
    const status = error.response?.status;
    // 5xx 通常包含 Prisma/SQL 等内部细节，不向用户暴露
    if (status != null && status >= 500) return fallback;

    const data = error.response?.data;
    if (typeof data === "string") return normalizeMessage(data, fallback);
    if (hasMessage(data)) {
      return normalizeMessage(data.message, fallback);
    }
  }
  // 2xx + code!=0 等业务错误在响应拦截器中转换为普通 Error，
  // 这里保留其 message，避免只显示兜底文案。
  if (error instanceof Error && error.message) {
    return normalizeMessage(error.message, fallback);
  }
  return fallback;
}

/**
 * 仅在开发环境输出错误详情
 *
 * 生产环境不要把 AxiosError 直接打到控制台：其 config.data 可能包含
 * 明文密码、Token 等敏感请求体。
 */
export function logError(context: string, error: unknown) {
  if (import.meta.env.DEV) {
    console.error(context, error);
  }
}

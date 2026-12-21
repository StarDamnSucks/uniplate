import axios, { type AxiosResponse } from "axios";

import {
  getAccessToken,
  getSessionEpoch,
  navigateTo,
  notifyAuthCleared,
  setAccessTokenGetter,
  setAccessTokenSetter,
  setClearAuthCallback,
  setNavigateCallback,
  setSessionEpochGetter,
  updateAccessToken,
} from "@/lib/auth-bridge";
import { getAuthCookie } from "@/lib/cookie.client";
import {
  clearCachedCsrfToken,
  getCachedCsrfToken,
  setCachedCsrfToken,
} from "@/lib/csrf-token";
import { RefreshQueue } from "@/lib/refresh-queue";
import {
  REFRESH_LOCK_RETRY_TIMEOUT_MS,
  withRefreshLock,
} from "@/lib/refresh-lock";
import type { LoginResponse } from "@/types/api";

export {
  clearCachedCsrfToken,
  setAccessTokenGetter,
  setAccessTokenSetter,
  setCachedCsrfToken,
  setClearAuthCallback,
  setNavigateCallback,
  setSessionEpochGetter,
};

/**
 * 从 AxiosResponse 中解包 data 字段，供 service 函数使用。
 *
 * ⚠️ 类型约定说明：
 * 响应拦截器会自动剥离后端包装层 `{ code, message, data: T }` → `T`，
 * 因此 `api.get<SysUser>` 的泛型 `SysUser` 应直接指向**业务数据类型**，
 * 而非包装后的响应类型。
 *
 * 该模式在各 service 文件中已一致使用，调用方无需再手动解包。
 */
export function unwrap<T>(response: AxiosResponse<T>): T {
  return response.data;
}

/** 扩展 Axios 配置类型，支持自定义选项 */
declare module "axios" {
  interface AxiosRequestConfig {
    /** 跳过自动 token 刷新（用于 refresh / getCurrentUser 等请求） */
    skipAuthRefresh?: boolean;
    /** 标记该请求已经因 401 重试过一次，避免刷新循环 */
    _retry?: boolean;
  }
}

/**
 * 分页响应转换帮助函数
 * 用于 .then() 链中，将后端分页数据的 rows 通过 transform 函数映射，
 * 消除 (res: any) 模式，通过泛型保留类型安全。
 *
 * @param transform - 单条数据转换函数
 * @returns 转换函数，可直接传入 .then()
 *
 * @example
 * api.get(...).then(unwrap).then(transformPaginated(transformUser))
 */
export function transformPaginated<T, U = unknown>(
  transform: (item: U) => T,
): <R extends { rows: U[]; total: number }>(
  res: R,
) => Omit<R, "rows"> & { rows: T[] } {
  return <R extends { rows: U[]; total: number }>(res: R) =>
    ({
      ...res,
      rows: (res.rows ?? []).map(transform),
    }) as Omit<R, "rows"> & { rows: T[] };
}

/**
 * 后端错误响应体。
 *
 * `code` 来自 @uniplate/contracts 的 ERROR_CODES（0 表示成功；错误码按域分段，
 * 未迁移的异常按 HTTP 状态落入通用域），HTTP 状态码仍表示传输语义。
 */
export interface ApiErrorBody {
  code: number;
  message: string;
  data: null;
  /** 本次请求的排障 ID（与 X-Request-Id 响应头一致），便于与服务端日志关联 */
  requestId?: string;
}

/** API 请求超时（毫秒）；刷新租约必须长于该值 */
export const API_TIMEOUT_MS = 30_000;

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || "/api",
  withCredentials: true,
  timeout: API_TIMEOUT_MS,
});

/**
 * 构造可选的 AbortSignal 配置项
 *
 * exactOptionalPropertyTypes 下不能把 `signal: undefined` 显式写入请求配置，
 * 未提供 signal 时省略该键，与 axios 的运行时行为保持一致。
 */
export function signalConfig(signal?: AbortSignal): { signal?: AbortSignal } {
  return signal ? { signal } : {};
}

/**
 * 构造创建类请求的幂等键配置
 *
 * 提供 key 时附加 `Idempotency-Key` 请求头；未提供时返回 undefined，
 * 请求头完全不出现，保持原有行为。
 */
export function idempotencyConfig(
  idempotencyKey?: string,
): { headers: { "Idempotency-Key": string } } | undefined {
  return idempotencyKey
    ? { headers: { "Idempotency-Key": idempotencyKey } }
    : undefined;
}

/** 401 刷新并发队列 */
const refreshQueue = new RefreshQueue();

/** 判断错误是否来自「会话代际已变」（跨标签登出/清理），这类错误没有 response */
function isSessionClearedError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === "session-cleared" ||
      error.message === "refresh-token-missing")
  );
}

/** 后端标准响应包装 */
interface ResponseEnvelope {
  code?: unknown;
  message?: unknown;
  data?: unknown;
}

/** 判断响应体是否为标准包装格式 { code, message, data } */
function isResponseEnvelope(payload: unknown): payload is ResponseEnvelope {
  return (
    payload !== null &&
    typeof payload === "object" &&
    "code" in payload &&
    "message" in payload &&
    "data" in payload
  );
}

/** 将未知的消息值格式化为可读文本，避免对象被默认字符串化 */
function formatMessage(value: unknown, fallback: string): string {
  if (typeof value === "string") return value;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  return fallback;
}

/** 将未知的 Promise 拒绝原因规范为 Error，保留已有 Error 实例（如 AxiosError 的 response） */
function toError(error: unknown, fallback = "请求失败"): Error {
  if (error instanceof Error) return error;
  if (typeof error === "string" && error) return new Error(error);
  return new Error(fallback);
}

/** 是否为取消/超时类错误（用于判断刷新锁等待是否超时） */
function isAbortError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const record = error as { name?: unknown; code?: unknown };
  return record.name === "AbortError" || record.code === "ERR_CANCELED";
}

/** 提取 Axios 错误中的 HTTP 响应状态码 */
function getResponseStatus(error: unknown): number | undefined {
  if (!axios.isAxiosError(error)) return undefined;
  return error.response?.status;
}

/**
 * 401 刷新后允许重放的 HTTP 方法。
 *
 * GET/HEAD/OPTIONS 是安全方法，PUT/DELETE 按 RFC 9110 幂等；POST 仅在携带
 * 非空 Idempotency-Key 时可重放（服务端按键去重并重放首次响应），
 * PATCH 及无 key 的 POST 仍不重放，避免 401 来自副作用之后的 handler 时重复执行。
 */
const REPLAYABLE_METHODS = new Set(["get", "head", "options", "put", "delete"]);

/** 请求配置是否带有非空 Idempotency-Key（兼容 AxiosHeaders 与普通对象） */
function hasIdempotencyKeyHeader(headers: unknown): boolean {
  if (
    headers === null ||
    headers === undefined ||
    typeof headers !== "object"
  ) {
    return false;
  }
  const getter = (headers as { get?: unknown }).get;
  if (typeof getter === "function") {
    const value: unknown = getter.call(headers, "Idempotency-Key");
    return typeof value === "string" && value.length > 0;
  }
  return Object.entries(headers as Record<string, unknown>).some(
    ([name, value]) =>
      name.toLowerCase() === "idempotency-key" &&
      typeof value === "string" &&
      value.length > 0,
  );
}

/** 该请求在 401 刷新成功后是否可以安全重放 */
function isReplayableRequest(config: {
  method?: string;
  headers?: unknown;
}): boolean {
  const method = (config.method ?? "get").toLowerCase();
  if (REPLAYABLE_METHODS.has(method)) return true;
  return method === "post" && hasIdempotencyKeyHeader(config.headers);
}

/**
 * 刷新 Access Token 并同步 CSRF 缓存
 *
 * 统一供 401 拦截器与会话恢复使用，避免两处刷新逻辑与 CSRF 写入方式漂移。
 */
export async function refreshAccessToken(
  signal?: AbortSignal,
  expectedEpoch?: number,
  /** 等待跨标签刷新锁的超时；等锁超时后的二次重试应传入更短的值 */
  lockTimeoutMs?: number,
) {
  // 刷新期间可能发生跨标签登出/401 清理；晚到的 token 不能写回已清除的会话。
  // expectedEpoch 由调用方在发起整个 401 流程前捕获，避免重试时重新取到新代际。
  const epoch = expectedEpoch ?? getSessionEpoch();
  if (getSessionEpoch() !== epoch) {
    throw new Error("session-cleared");
  }
  const { data } = await withRefreshLock(
    () =>
      api.post<LoginResponse>(
        "/auth/refresh",
        {},
        { skipAuthRefresh: true, ...signalConfig(signal) },
      ),
    lockTimeoutMs,
  );
  if (!data?.accessToken) {
    throw new Error("refresh-token-missing");
  }
  if (getSessionEpoch() !== epoch) {
    throw new Error("session-cleared");
  }
  updateAccessToken(data.accessToken);
  setCachedCsrfToken(data.csrfToken);
  return data;
}

// ─── 请求拦截器 ──────────────────────────────────────────────
api.interceptors.request.use((config) => {
  // CSRF Token：以服务端实际比对的 Cookie 为准；内存缓存仅作 Cookie 不可读时的兜底。
  // 多标签页场景下 Cookie 会被其他标签页刷新轮换，优先读缓存会发送过期值导致 401。
  // 生产 HTTPS 下名为 __Host-csrf_token，这里两种写法都兼容
  const csrfToken = getAuthCookie("csrf_token") || getCachedCsrfToken();
  if (csrfToken) {
    config.headers["X-CSRF-Token"] = csrfToken;
  }
  // Authorization：token 存在时覆盖；token 为空时必须显式移除。
  // 401 重放复用原 config，只做「有 token 才覆盖」会把旧 AT 带回去。
  const token = getAccessToken();
  if (token) {
    // 避免双重 Bearer 前缀（token 可能已包含 "Bearer "）
    config.headers.Authorization = token.startsWith("Bearer ")
      ? token
      : `Bearer ${token}`;
  } else if (config.headers) {
    delete config.headers.Authorization;
  }
  return config;
});

// ─── 响应拦截器 ──────────────────────────────────────────────
api.interceptors.response.use(
  (response) => {
    // 解包 { code, message, data } → data，保持 AxiosResponse 结构以保留类型信息
    const payload: unknown = response.data;
    // 仅解包标准格式 { code, message, data }，避免误解包含 data 字段的普通对象
    if (isResponseEnvelope(payload)) {
      // 防御性校验：2xx + code!=0 也应视为失败，避免把错误当成功
      if (payload.code !== 0) {
        return Promise.reject(
          new Error(formatMessage(payload.message, "请求失败")),
        );
      }
      response.data = payload.data;
    }
    return response;
  },
  async (error: unknown) => {
    const axiosError = axios.isAxiosError<unknown, unknown>(error)
      ? error
      : null;
    const originalRequest = axiosError?.config;
    const rejectReason = toError(error);

    // 无 config（非 Axios 错误/极少数网络错误）时直接透传，避免后续解引用抛 TypeError
    if (!originalRequest) {
      return Promise.reject(rejectReason);
    }

    // 跳过自动刷新的请求
    if (originalRequest.skipAuthRefresh) {
      return Promise.reject(rejectReason);
    }

    const status = axiosError?.response?.status;

    // 已重试过一次但仍 401（二次失败），说明 Token 即使刷新后仍无效
    if (status === 401 && originalRequest._retry) {
      clearCachedCsrfToken();
      notifyAuthCleared();
      navigateTo("/auth/login");
      return Promise.reject(rejectReason);
    }

    // 401 → 尝试刷新 token（带并发锁）
    if (status === 401 && !originalRequest._retry) {
      // 无幂等键的 POST 与 PATCH：刷新会话后也不重放，
      // 避免 401 来自副作用之后的 handler 时重复执行；
      // 带 Idempotency-Key 的 POST 复用原 config 重放（请求头保持不变）。
      const replayable = isReplayableRequest(originalRequest);

      // 如果正在刷新中，排队等待
      if (refreshQueue.refreshing) {
        // 排队请求同样标记为已重试，避免刷新成功后再次 401 时重复触发刷新
        originalRequest._retry = true;
        return new Promise((resolve, reject) => {
          refreshQueue.enqueue({
            resolve: () =>
              replayable ? resolve(api(originalRequest)) : reject(rejectReason),
            reject: (reason: unknown) => reject(toError(reason)),
          });
        });
      }

      originalRequest._retry = true;
      // 在整段 401 处理（含锁超时重试）开始前捕获代际，
      // 期间任何 clearAuth 都会让后续重试被拒绝。
      const sessionEpoch = getSessionEpoch();
      refreshQueue.start();

      try {
        // 刷新成功，helper 内已更新 store token 与 CSRF 缓存
        await refreshAccessToken(undefined, sessionEpoch);
        refreshQueue.resolveAll();
        return replayable ? api(originalRequest) : Promise.reject(rejectReason);
      } catch (refreshError: unknown) {
        // 仅 401/403 表示会话确实失效；网络中断、429、5xx 等应保留 Token 供重试
        const refreshStatus = getResponseStatus(refreshError);
        const isAbort = isAbortError(refreshError);

        // 等跨标签刷新锁超时：不清认证，短暂等待后重试一次；
        // 仍失败则给出明确提示，避免用户看到「已登录但全页报错」却无原因。
        if (isAbort) {
          // 不要提前 reject 队列：重试可能成功，排队请求应继续等待并统一重放。
          try {
            await new Promise((resolve) => setTimeout(resolve, 300));
            // 二次重试只等 3s 锁：首次等锁可能已耗 15s，再按 15s 等会叠加
            // 刷新请求本身逼近 axios 30s 超时，排队请求全部挂起。
            await refreshAccessToken(
              undefined,
              sessionEpoch,
              REFRESH_LOCK_RETRY_TIMEOUT_MS,
            );
            refreshQueue.resolveAll();
            return replayable
              ? api(originalRequest)
              : Promise.reject(rejectReason);
          } catch (retryError: unknown) {
            refreshQueue.rejectAll(retryError);
            // 第二次刷新也可能真的是 401/403（例如另一标签页已轮换会话）：
            // 与正常失败分支保持一致，清除认证并跳转登录页。
            const retryStatus = getResponseStatus(retryError);
            if (retryStatus === 401 || retryStatus === 403) {
              clearCachedCsrfToken();
              notifyAuthCleared();
              navigateTo("/auth/login");
              return Promise.reject(toError(retryError));
            }
            // session-cleared 没有 response：真实原因是会话代际已被推进
            // （通常是另一标签页登出）。直接透出真实原因而不是统一报「繁忙」，
            // 否则用户会反复重试一个已不存在的会话。
            if (isSessionClearedError(retryError)) {
              clearCachedCsrfToken();
              notifyAuthCleared();
              navigateTo("/auth/login");
              return Promise.reject(toError(retryError));
            }
            return Promise.reject(new Error("会话刷新繁忙，请稍后重试"));
          }
        }

        refreshQueue.rejectAll(refreshError);
        if (refreshStatus === 401 || refreshStatus === 403) {
          clearCachedCsrfToken();
          notifyAuthCleared();
          navigateTo("/auth/login");
        }
        return Promise.reject(toError(refreshError));
      } finally {
        refreshQueue.finish();
      }
    }

    return Promise.reject(rejectReason);
  },
);

export default api;

import type {
  AccountDataExport,
  CurrentUserResponse,
  LoginDto,
  LoginResponse,
  SuccessResponse,
} from "@/types/api";
import api, {
  clearCachedCsrfToken,
  refreshAccessToken,
  setCachedCsrfToken,
  signalConfig,
  unwrap,
} from "./api";

/** 登录请求参数（来自 OpenAPI 契约） */
export type LoginParams = LoginDto;

/** 登录响应数据（来自 OpenAPI 契约） */
export type LoginResult = LoginResponse;

/** 用户信息（来自 OpenAPI 契约） */
export type UserInfo = CurrentUserResponse;

/** 缓存响应中的 CSRF Token，保证后续请求使用与服务端 Cookie 配对的值 */
function syncCsrfToken(result: LoginResult): LoginResult {
  setCachedCsrfToken(result.csrfToken);
  return result;
}

/** 用户登录 */
export function login(params: LoginParams) {
  return api
    .post<LoginResponse>("/auth/login", params, { skipAuthRefresh: true })
    .then(unwrap)
    .then(syncCsrfToken);
}

/** 刷新令牌（通过跨标签页锁串行化，避免多标签同时轮换互相踢下线） */
export function refreshToken(
  signal?: AbortSignal,
  expectedEpoch?: number,
): Promise<LoginResult> {
  return refreshAccessToken(signal, expectedEpoch);
}

/** 修改当前用户密码 */
export function changePassword(data: {
  oldPassword: string;
  newPassword: string;
}) {
  return api.post<SuccessResponse>("/auth/change-password", data).then(unwrap);
}

/** 导出当前用户的个人数据（结构化 JSON，由页面负责下载） */
export function exportAccountData() {
  return api.get<AccountDataExport>("/auth/export-data").then(unwrap);
}

/**
 * 注销当前账号
 *
 * 服务端会匿名化账号并撤销全部会话；成功后清空本地 CSRF 缓存。
 */
export function deleteAccount(password: string) {
  return api
    .post<SuccessResponse>("/auth/delete-account", { password })
    .then(unwrap)
    .finally(() => clearCachedCsrfToken());
}

/** 用户登出 */
export function logout() {
  return api
    .post<SuccessResponse>("/auth/logout")
    .then(unwrap)
    .finally(() => clearCachedCsrfToken());
}

/** 获取当前用户信息（从后端获取完整用户信息和权限） */
export function getCurrentUser(signal?: AbortSignal) {
  return api
    .get<CurrentUserResponse>("/auth/me", {
      skipAuthRefresh: true,
      ...signalConfig(signal),
    })
    .then(unwrap);
}

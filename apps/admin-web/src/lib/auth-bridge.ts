/**
 * 认证状态桥接层
 *
 * 避免 axios 拦截器直接依赖 React/Zustand：由 AuthProvider 在挂载时注册回调，
 * 拦截器只通过本模块读取 token、更新 token 或触发清理/导航。
 */
let accessTokenGetter: (() => string | null) | null = null;
let accessTokenSetter: ((token: string) => void) | null = null;
let sessionEpochGetter: (() => number) | null = null;
let clearAuthCallback: (() => void) | null = null;
let navigateCallback: ((path: string) => void) | null = null;

/** 注册 Access Token 获取函数 */
export function setAccessTokenGetter(getter: () => string | null) {
  accessTokenGetter = getter;
}

/** 注册 Access Token 设置函数 */
export function setAccessTokenSetter(setter: (token: string) => void) {
  accessTokenSetter = setter;
}

/** 注册会话代际读取函数 */
export function setSessionEpochGetter(getter: () => number) {
  sessionEpochGetter = getter;
}

/** 注册清除认证状态回调 */
export function setClearAuthCallback(cb: () => void) {
  clearAuthCallback = cb;
}

/** 注册导航回调 */
export function setNavigateCallback(cb: (path: string) => void) {
  navigateCallback = cb;
}

/** 读取当前 Access Token */
export function getAccessToken(): string | null {
  return accessTokenGetter?.() ?? null;
}

/** 读取当前会话代际（未挂载 AuthProvider 时为 0） */
export function getSessionEpoch(): number {
  return sessionEpochGetter?.() ?? 0;
}

/** 更新 Access Token */
export function updateAccessToken(token: string): void {
  accessTokenSetter?.(token);
}

/** 清除认证状态 */
export function notifyAuthCleared(): void {
  clearAuthCallback?.();
}

/** 跳转到指定路径 */
export function navigateTo(path: string): void {
  navigateCallback?.(path);
}

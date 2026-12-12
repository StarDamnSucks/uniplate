/** 内存中缓存的 CSRF Token（避免依赖 cookie 传播时序） */
let cachedCsrfToken: string | null = null;

/** 清除缓存的 CSRF Token（登出/刷新失败时调用） */
export function clearCachedCsrfToken() {
  cachedCsrfToken = null;
}

/** 更新缓存的 CSRF Token（登录/刷新成功后调用） */
export function setCachedCsrfToken(token: string | null | undefined) {
  cachedCsrfToken = token ?? null;
}

/** 读取缓存的 CSRF Token */
export function getCachedCsrfToken(): string | null {
  return cachedCsrfToken;
}

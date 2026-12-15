/**
 * @file 生产环境强制 HTTPS
 *
 * 认证 Cookie 在生产使用 `__Host-` 前缀（Secure + Path=/ + 无 Domain），
 * 明文 HTTP 下浏览器既不会保存也不会发送，界面却可能显示「已登出」而
 * 服务端会话仍然有效。因此在渲染前把明文 HTTP 的生产页面跳到 HTTPS，
 * 让登出/续期都发生在安全通道上。
 */

/** 仅依赖的 location 字段，便于单元测试 */
export interface LocationLike {
  protocol: string;
  hostname: string;
  host: string;
  pathname: string;
  search: string;
  hash: string;
  replace: (url: string) => void;
}

/**
 * 是否需要强制跳转 HTTPS
 *
 * @param location - 当前地址（至少包含 protocol/hostname）
 * @param isProduction - 是否为生产构建
 * @returns 明文 HTTP 的生产页面返回 true
 */
export function shouldForceHttps(
  location: Pick<LocationLike, "protocol" | "hostname">,
  isProduction: boolean,
): boolean {
  if (!isProduction || location.protocol !== "http:") return false;
  // 浏览器把 localhost 视为安全上下文（Secure Cookie 仍可用），
  // 保留本地预览生产构建的能力。
  return !["localhost", "127.0.0.1", "[::1]", "::1"].includes(
    location.hostname,
  );
}

/**
 * 必要时跳转到 HTTPS
 *
 * @param location - 当前地址，默认 window.location
 * @param isProduction - 是否为生产构建，默认读取 Vite 的 import.meta.env.PROD
 * @returns 是否已发起跳转
 */
export function forceHttpsIfNeeded(
  location: LocationLike = window.location,
  isProduction: boolean = import.meta.env.PROD,
): boolean {
  if (!shouldForceHttps(location, isProduction)) return false;
  location.replace(
    `https://${location.host}${location.pathname}${location.search}${location.hash}`,
  );
  return true;
}

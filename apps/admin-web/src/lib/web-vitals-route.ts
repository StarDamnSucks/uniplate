import {
  WEB_VITAL_ROUTES,
  type WebVitalRoute,
} from "@uniplate/contracts/client";

const KNOWN_ROUTES = new Set<string>(WEB_VITAL_ROUTES);

/**
 * 把当前 pathname 归一化为白名单路由标签
 *
 * 去掉查询串/哈希与末尾斜杠；未收录的路径（如 404）统一为 `/other`，
 * 保证上报到后端的标签不会无限增长。
 *
 * @param pathname - window.location.pathname 或任意路径
 * @returns 白名单内的路由标签
 */
export function resolveWebVitalRoute(pathname: string): WebVitalRoute {
  const withoutQuery = pathname.split(/[?#]/)[0] ?? "";
  const normalized = withoutQuery.replace(/\/+$/, "") || "/";
  return KNOWN_ROUTES.has(normalized)
    ? (normalized as WebVitalRoute)
    : "/other";
}

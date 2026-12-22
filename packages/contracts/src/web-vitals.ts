/**
 * @file Web Vitals 采集契约
 *
 * 前端与后端共用指标名、路由白名单与上报路径，避免路由标签漂移，
 * 也防止匿名请求用任意路径放大 Prometheus label 基数。
 */

/** 采集的 Core Web Vitals 指标（小写，与 Prometheus label 一致） */
export const WEB_VITAL_METRICS = ["lcp", "inp", "cls"] as const;

/** Web Vitals 指标名 */
export type WebVitalMetric = (typeof WEB_VITAL_METRICS)[number];

/**
 * 允许上报的页面路由白名单
 *
 * 只使用固定页面路径，不包含动态参数；未知路径统一归入 `/other`。
 */
export const WEB_VITAL_ROUTES = [
  "/auth/login",
  "/auth/change-password",
  "/privacy",
  "/dashboard/default",
  "/account",
  "/system/users",
  "/system/roles",
  "/system/menus",
  "/system/depts",
  "/system/feature-flags",
  "/system/logs/operation",
  "/system/logs/login",
  "/other",
] as const;

/** Web Vitals 页面路由标签 */
export type WebVitalRoute = (typeof WEB_VITAL_ROUTES)[number];

/** Web Vitals 上报路径（相对 API 基础路径） */
export const WEB_VITAL_REPORT_PATH = "/metrics/web-vitals";

/** 单条 Web Vitals 上报载荷；LCP/INP 单位为毫秒，CLS 无量纲 */
export interface WebVitalReport {
  /** 指标名 */
  metric: WebVitalMetric;
  /** 指标值（LCP/INP 为毫秒，CLS 为无量纲累计值） */
  value: number;
  /** 页面路由标签（必须在白名单内） */
  route: WebVitalRoute;
}

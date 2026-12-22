import {
  WEB_VITAL_REPORT_PATH,
  type WebVitalReport,
} from "@uniplate/contracts/client";

/**
 * 读取 Web Vitals 上报地址
 *
 * 与 axios 实例使用同一个 `VITE_API_BASE_URL`，默认走同源 `/api` 代理。
 *
 * @returns 上报端点 URL
 */
export function resolveWebVitalEndpoint(): string {
  const base = (import.meta.env.VITE_API_BASE_URL || "/api").replace(
    /\/+$/,
    "",
  );
  return `${base}${WEB_VITAL_REPORT_PATH}`;
}

/**
 * 上报单条 Web Vitals 采样
 *
 * 使用 `fetch(..., { keepalive: true })` 而不是 axios：页面隐藏/卸载时
 * 指标才最终确定，keepalive 能提高请求送达率；该端点不需要认证，也不应
 * 触发 401 刷新拦截器。上报失败静默忽略，绝不影响页面。
 *
 * @param report - 指标名、数值与路由标签
 */
export function reportWebVital(report: WebVitalReport): void {
  if (typeof fetch !== "function") return;
  try {
    void fetch(resolveWebVitalEndpoint(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      credentials: "same-origin",
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // fetch 同步抛错（如非法 URL）时忽略，埋点失败不能影响业务
  }
}

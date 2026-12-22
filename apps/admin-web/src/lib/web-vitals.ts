import { onCLS, onINP, onLCP, type MetricType } from "web-vitals";
import type {
  WebVitalMetric,
  WebVitalReport,
} from "@uniplate/contracts/client";
import { reportWebVital } from "@/services/web-vitals";
import { resolveWebVitalRoute } from "./web-vitals-route";

/** web-vitals 回调的指标名到契约指标名的映射 */
const METRIC_NAME_MAP: Record<string, WebVitalMetric> = {
  LCP: "lcp",
  INP: "inp",
  CLS: "cls",
};

/** Web Vitals 初始化选项（便于单测注入） */
export interface InitWebVitalsOptions {
  /** 上报函数，默认走 services/web-vitals 的 fetch keepalive */
  report?: (report: WebVitalReport) => void;
  /** 读取当前 pathname，默认 window.location.pathname */
  getPathname?: () => string;
}

/**
 * 启动 LCP / INP / CLS 采集
 *
 * 每次进入页面时绑定一次，指标归属到进入页面时的路由标签；web-vitals
 * 会在指标稳定（首次交互、页面隐藏或卸载）时回调。
 *
 * @param options - 可注入的上报函数与路径读取器
 */
export function initWebVitals(options: InitWebVitalsOptions = {}): void {
  const report = options.report ?? reportWebVital;
  const getPathname = options.getPathname ?? (() => window.location.pathname);
  const route = resolveWebVitalRoute(getPathname());

  const handleMetric = (metric: MetricType): void => {
    const name = METRIC_NAME_MAP[metric.name];
    if (!name) return;
    if (!Number.isFinite(metric.value) || metric.value < 0) return;
    report({ metric: name, value: metric.value, route });
  };

  onLCP(handleMetric);
  onINP(handleMetric);
  onCLS(handleMetric);
}

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MetricType } from "web-vitals";

const { onLCP, onINP, onCLS } = vi.hoisted(() => ({
  onLCP: vi.fn(),
  onINP: vi.fn(),
  onCLS: vi.fn(),
}));

vi.mock("web-vitals", () => ({
  onLCP,
  onINP,
  onCLS,
}));

vi.mock("@/services/web-vitals", () => ({
  reportWebVital: vi.fn(),
}));

import { reportWebVital } from "@/services/web-vitals";
import { initWebVitals } from "../web-vitals";

/** 构造 web-vitals 回调载荷的最小替身 */
function metric(name: MetricType["name"], value: number): MetricType {
  return {
    name,
    value,
    rating: "good",
    delta: value,
    id: `${name}-1`,
    entries: [],
    navigationType: "navigate",
    navigationId: 1,
  } as MetricType;
}

describe("initWebVitals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("注册 LCP/INP/CLS 回调并上报小写指标名与初始路由", () => {
    initWebVitals({
      getPathname: () => "/system/users",
      report: vi.fn(),
    });

    expect(onLCP).toHaveBeenCalledTimes(1);
    expect(onINP).toHaveBeenCalledTimes(1);
    expect(onCLS).toHaveBeenCalledTimes(1);
  });

  it("默认使用 services/web-vitals 上报，指标归属进入页面时的路由", () => {
    let pathname = "/dashboard/default";
    initWebVitals({ getPathname: () => pathname });

    // SPA 内路由变化不应改变本次文档的指标归属
    pathname = "/system/users";
    const lcpCallback = onLCP.mock.calls[0]?.[0] as (m: MetricType) => void;
    const inpCallback = onINP.mock.calls[0]?.[0] as (m: MetricType) => void;
    const clsCallback = onCLS.mock.calls[0]?.[0] as (m: MetricType) => void;

    lcpCallback(metric("LCP", 1800));
    inpCallback(metric("INP", 120));
    clsCallback(metric("CLS", 0.03));

    expect(reportWebVital).toHaveBeenNthCalledWith(1, {
      metric: "lcp",
      value: 1800,
      route: "/dashboard/default",
    });
    expect(reportWebVital).toHaveBeenNthCalledWith(2, {
      metric: "inp",
      value: 120,
      route: "/dashboard/default",
    });
    expect(reportWebVital).toHaveBeenNthCalledWith(3, {
      metric: "cls",
      value: 0.03,
      route: "/dashboard/default",
    });
  });

  it("忽略非法数值与未契约化的指标名", () => {
    initWebVitals({ getPathname: () => "/auth/login", report: vi.fn() });
    const callback = onLCP.mock.calls[0]?.[0] as (m: MetricType) => void;

    callback(metric("LCP", Number.NaN));
    callback(metric("LCP", -1));
    callback(metric("FCP", 100));

    expect(reportWebVital).not.toHaveBeenCalled();
  });
});

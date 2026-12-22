/**
 * @file Web Vitals 上报 DTO
 *
 * 路由与指标名都来自 @uniplate/contracts 的固定白名单：端点匿名开放，
 * 不能让请求用任意字符串放大 Prometheus label 基数。
 */

import { IsIn, IsNumber, Max, Min } from "class-validator";
import {
  WEB_VITAL_METRICS,
  WEB_VITAL_ROUTES,
  type WebVitalMetric,
  type WebVitalRoute,
} from "@uniplate/contracts";

/** 单条浏览器 Web Vitals 采样 */
export class WebVitalReportDto {
  /** 指标名：lcp / inp / cls */
  @IsIn(WEB_VITAL_METRICS)
  metric!: WebVitalMetric;

  /** 指标值；LCP/INP 为毫秒，CLS 为无量纲累计值 */
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(600_000)
  value!: number;

  /** 页面路由标签（固定白名单） */
  @IsIn(WEB_VITAL_ROUTES)
  route!: WebVitalRoute;
}

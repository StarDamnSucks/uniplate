/**
 * @file Prometheus 指标服务
 *
 * 注册进程默认指标与 HTTP 请求计数/耗时直方图。
 * 仅在 METRICS_ENABLED=true 时通过 /metrics 暴露。
 */

import { Injectable } from "@nestjs/common";
import {
  collectDefaultMetrics,
  Counter,
  Histogram,
  Registry,
} from "prom-client";
import { getEnv } from "@/config/env";

@Injectable()
export class MetricsService {
  private readonly registry = new Registry();

  /**
   * 启动时读取一次校验后的配置
   *
   * 指标开关在进程生命周期内不变；每条请求都重新校验 env 会让高频
   * `observe()` 承担不必要的解析开销。
   */
  private readonly config = getEnv();

  private readonly httpRequests = new Counter({
    name: "http_requests_total",
    help: "HTTP 请求总数",
    labelNames: ["method", "route", "status"],
    registers: [this.registry],
  });

  private readonly httpDuration = new Histogram({
    name: "http_request_duration_seconds",
    help: "HTTP 请求耗时（秒）",
    labelNames: ["method", "route", "status"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [this.registry],
  });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }

  /** 指标端点是否启用 */
  get enabled(): boolean {
    return this.config.METRICS_ENABLED === "true";
  }

  /** 记录一次 HTTP 请求 */
  observe(
    method: string,
    route: string,
    status: number,
    durationSeconds: number,
  ): void {
    if (!this.enabled) return;
    const labels = {
      method,
      route,
      status: String(status),
    };
    this.httpRequests.inc(labels);
    this.httpDuration.observe(labels, durationSeconds);
  }

  /** 输出 Prometheus 文本格式 */
  metrics(): Promise<string> {
    return this.registry.metrics();
  }

  /** Prometheus Content-Type */
  get contentType(): string {
    return this.registry.contentType;
  }
}

/**
 * @file Prometheus 指标单元测试
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnauthorizedException, NotFoundException } from "@nestjs/common";
import { OPERATION_LOG_STATS } from "@uniplate/server-core";
import { LOGIN_LOG_STATS } from "@uniplate/system-core";
import { MetricsService } from "@/metrics/metrics.service";
import {
  MetricsMiddleware,
  normalizeHttpMethod,
} from "@/metrics/metrics.middleware";
import {
  isMetricsAuthorized,
  MetricsController,
} from "@/metrics/metrics.controller";

describe("MetricsService", () => {
  // 启用指标时必须同时配置 Token，否则 env 校验会拒绝
  beforeEach(() => {
    vi.stubEnv("METRICS_TOKEN", "test-token");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("启用后应输出 HTTP 请求指标", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const service = new MetricsService();
    service.observe("GET", "/sys-users", 200, 0.012);

    const output = await service.metrics();

    expect(output).toContain("http_requests_total");
    expect(output).toContain("http_request_duration_seconds");
    expect(output).toContain('route="/sys-users"');
    expect(output).toContain("operation_log_write_success_total");
    expect(output).toContain("operation_log_lost_total");
    expect(output).toContain("login_log_write_success_total");
    expect(output).toContain("login_log_lost_total");
  });

  it("登录日志指标应读取共享投递统计", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const previous = { ...LOGIN_LOG_STATS };
    Object.assign(LOGIN_LOG_STATS, {
      written: 9,
      retries: 4,
      deadLettered: 0,
      lost: 2,
      pending: 3,
    });

    try {
      const output = await new MetricsService().metrics();

      expect(output).toContain("login_log_write_success_total 9");
      expect(output).toContain("login_log_write_retry_total 4");
      expect(output).toContain("login_log_lost_total 2");
      expect(output).toContain("login_log_pending 3");
    } finally {
      Object.assign(LOGIN_LOG_STATS, previous);
    }
  });

  it("操作日志指标应读取共享投递统计", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const previous = { ...OPERATION_LOG_STATS };
    Object.assign(OPERATION_LOG_STATS, {
      written: 7,
      retries: 3,
      deadLettered: 2,
      lost: 1,
      pending: 4,
      spooled: 9,
      replayed: 5,
      spoolFailures: 2,
      spoolPending: 3,
    });

    try {
      const output = await new MetricsService().metrics();

      expect(output).toContain("operation_log_write_success_total 7");
      expect(output).toContain("operation_log_write_retry_total 3");
      expect(output).toContain("operation_log_dead_letter_total 2");
      expect(output).toContain("operation_log_lost_total 1");
      expect(output).toContain("operation_log_pending 4");
      expect(output).toContain("operation_log_spooled_total 9");
      expect(output).toContain("operation_log_spool_replayed_total 5");
      expect(output).toContain("operation_log_spool_failure_total 2");
      expect(output).toContain("operation_log_spool_pending 3");
    } finally {
      Object.assign(OPERATION_LOG_STATS, previous);
    }
  });

  it("连接池指标应在抓取时刷新 Prisma 快照", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const getPoolMetrics = vi.fn().mockResolvedValue({
      open: 6,
      used: 4,
      available: 2,
      waiting: 3,
    });
    const service = new MetricsService({ getPoolMetrics } as never);

    const output = await service.metrics();

    expect(getPoolMetrics).toHaveBeenCalledTimes(1);
    expect(output).toContain("db_pool_connections_used 4");
    expect(output).toContain("db_pool_connections_available 2");
    expect(output).toContain("db_pool_connections_waiting 3");
  });

  it("连接池读取失败时保留上次采样，且不影响指标端点", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const getPoolMetrics = vi
      .fn()
      .mockResolvedValueOnce({ open: 6, used: 4, available: 2, waiting: 3 })
      .mockRejectedValueOnce(new Error("db down"));
    const service = new MetricsService({ getPoolMetrics } as never);

    await service.metrics();
    const output = await service.metrics();

    expect(output).toContain("db_pool_connections_used 4");
    expect(output).toContain("http_requests_total");
  });

  it("未启用时不累计任何请求序列", async () => {
    vi.stubEnv("METRICS_ENABLED", "");
    const service = new MetricsService();
    service.observe("GET", "/unique-path", 404, 0.001);

    const output = await service.metrics();

    expect(output).not.toContain('route="/unique-path"');
  });

  it("未匹配路由统一记为 unmatched，避免原始路径放大基数", () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const service = new MetricsService();
    const observe = vi.spyOn(service, "observe");
    const middleware = new MetricsMiddleware(service);
    let onFinish: (() => void) | undefined;

    middleware.use(
      {
        method: "GET",
        path: "/x/random-anonymous-path",
        baseUrl: "",
        route: undefined,
      } as never,
      {
        statusCode: 404,
        on: (event: string, callback: () => void) => {
          if (event === "finish") onFinish = callback;
        },
      } as never,
      () => undefined,
    );
    onFinish?.();

    expect(observe).toHaveBeenCalledWith(
      "GET",
      "unmatched",
      404,
      expect.any(Number),
    );
  });

  it("客户端提前断开时记为 499，避免请求凭空消失", () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const service = new MetricsService();
    const observe = vi.spyOn(service, "observe");
    const middleware = new MetricsMiddleware(service);
    let onClose: (() => void) | undefined;

    middleware.use(
      {
        method: "POST",
        path: "/sys-users",
        baseUrl: "",
        route: { path: "/sys-users" },
      } as never,
      {
        statusCode: 200,
        on: (event: string, callback: () => void) => {
          if (event === "close") onClose = callback;
        },
      } as never,
      () => undefined,
    );
    onClose?.();

    expect(observe).toHaveBeenCalledWith(
      "POST",
      "/sys-users",
      499,
      expect.any(Number),
    );
  });

  it("未知 HTTP 方法应归一化为 OTHER，避免标签基数失控", () => {
    expect(normalizeHttpMethod("get")).toBe("GET");
    expect(normalizeHttpMethod("PROPFIND")).toBe("OTHER");
    expect(normalizeHttpMethod(undefined)).toBe("OTHER");
  });
});

describe("MetricsController", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("未启用时应返回 404", async () => {
    vi.stubEnv("METRICS_ENABLED", "");
    const controller = new MetricsController(new MetricsService());
    const res = { setHeader: vi.fn(), send: vi.fn() } as any;

    await expect(controller.getMetrics(undefined, res)).rejects.toThrow(
      NotFoundException,
    );
  });

  it("启用后 Token 不匹配应拒绝", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    vi.stubEnv("METRICS_TOKEN", "secret-token");
    const controller = new MetricsController(new MetricsService());
    const res = { setHeader: vi.fn(), send: vi.fn() } as any;

    await expect(
      controller.getMetrics("Bearer wrong", res),
    ).rejects.toThrow(UnauthorizedException);
  });

  it("启用后应返回指标文本", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    vi.stubEnv("METRICS_TOKEN", "secret-token");
    const controller = new MetricsController(new MetricsService());
    const res = { setHeader: vi.fn(), send: vi.fn() } as any;

    await controller.getMetrics("Bearer secret-token", res);

    expect(res.setHeader).toHaveBeenCalledWith(
      "Content-Type",
      expect.stringContaining("text/plain"),
    );
    expect(res.send).toHaveBeenCalledWith(
      expect.stringContaining("http_requests_total"),
    );
  });

  it("未配置 Token 时必须拒绝而不是匿名放行", () => {
    expect(isMetricsAuthorized(undefined, undefined)).toBe(false);
    expect(isMetricsAuthorized("Bearer anything", "")).toBe(false);
  });

  it("Token 正确时才放行，错误 Token 一律拒绝", () => {
    expect(isMetricsAuthorized("Bearer secret", "secret")).toBe(true);
    expect(isMetricsAuthorized("Bearer wrong", "secret")).toBe(false);
    expect(isMetricsAuthorized(undefined, "secret")).toBe(false);
    expect(isMetricsAuthorized("Basic secret", "secret")).toBe(false);
  });
});

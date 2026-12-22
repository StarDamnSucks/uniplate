/**
 * @file Prometheus 指标单元测试
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UnauthorizedException, NotFoundException } from "@nestjs/common";
import {
  notifyPrismaQuery,
  notifyRedisCommand,
  OPERATION_LOG_STATS,
  THROTTLER_REJECTED_STATS,
} from "@uniplate/server-core";
import {
  GEO_LOOKUP_STATS,
  LOG_ARCHIVE_STATS,
  LOGIN_LOG_STATS,
  notifyGeoLookup,
  RBAC_CACHE_STATS,
} from "@uniplate/system-core";
import { MetricsService } from "@/metrics/metrics.service";
import {
  MetricsMiddleware,
  normalizeHttpMethod,
} from "@/metrics/metrics.middleware";
import {
  isMetricsAuthorized,
  MetricsController,
} from "@/metrics/metrics.controller";
import {
  parseRedisInfo,
  readRedisErrorCount,
} from "@/metrics/redis-info";

/** 一段包含各 INFO section 的代表性输出（CRLF，模拟真实 Redis） */
const REDIS_INFO = [
  "# Server",
  "redis_version:7.4.0",
  "executable:/data/redis-server",
  "# Memory",
  "used_memory:1000",
  "used_memory_rss:1200",
  "used_memory_peak:1500",
  "maxmemory:2000",
  "mem_fragmentation_ratio:1.20",
  "# Stats",
  "connected_clients:3",
  "rejected_connections:4",
  "evicted_keys:0",
  "total_error_replies:5",
  "# Errorstats",
  "errorstat_OOM:count=2",
  "# Persistence",
  "aof_rewrite_in_progress:0",
  "aof_last_write_status:ok",
  "rdb_last_bgsave_status:ok",
  "rdb_last_cow_size:2048",
  "aof_last_cow_size:4096",
].join("\r\n");

/** 构造 RedisService 的最小替身 */
function createRedis(info = REDIS_INFO, slowlogLength = 7) {
  return {
    getClient: () => ({ status: "ready" }),
    get: vi.fn().mockResolvedValue(null),
    info: vi.fn().mockResolvedValue(info),
    slowlogLength: vi.fn().mockResolvedValue(slowlogLength),
    ping: vi.fn().mockResolvedValue("PONG"),
  };
}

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
    // _total 必须导出为 counter，当前积压保持 gauge
    expect(output).toContain("# TYPE operation_log_lost_total counter");
    expect(output).toContain("# TYPE operation_log_write_success_total counter");
    expect(output).toContain("# TYPE login_log_lost_total counter");
    expect(output).toContain("# TYPE rbac_cache_version_bump_failures_total counter");
    expect(output).toContain("# TYPE operation_log_pending gauge");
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

  it("RBAC 缓存失效补偿指标应读取共享统计", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const previous = { ...RBAC_CACHE_STATS };
    Object.assign(RBAC_CACHE_STATS, {
      bumpFailures: 6,
      recoveredKeys: 4,
      abandonedKeys: 2,
    });

    try {
      const output = await new MetricsService().metrics();

      expect(output).toContain("rbac_cache_version_bump_failures_total 6");
      expect(output).toContain("rbac_cache_version_recovered_total 4");
      expect(output).toContain("rbac_cache_version_abandoned_total 2");
    } finally {
      Object.assign(RBAC_CACHE_STATS, previous);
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
    expect(output).toContain("db_pool_connections_open 6");
    expect(output).toContain("db_pool_connections_used 4");
    expect(output).toContain("db_pool_connections_available 2");
    expect(output).toContain("db_pool_connections_waiting 3");
  });

  it("Prisma 查询耗时按白名单操作类型记录，且注销后不再收集", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const service = new MetricsService();
    try {
      notifyPrismaQuery("SELECT", 0.012);
      notifyPrismaQuery("INSERT", 0.3);
      const output = await service.metrics();

      expect(output).toContain("# TYPE db_query_duration_seconds histogram");
      expect(output).toContain('db_query_duration_seconds_count{operation="SELECT"} 1');
      expect(output).toContain(
        'db_query_duration_seconds_bucket{le="0.025",operation="SELECT"} 1',
      );
      expect(output).toContain('db_query_duration_seconds_count{operation="INSERT"} 1');
      expect(output).not.toContain('operation="UPDATE"');

      service.onModuleDestroy();
      notifyPrismaQuery("SELECT", 1);
      const afterDestroy = await service.metrics();
      expect(afterDestroy).toContain(
        'db_query_duration_seconds_count{operation="SELECT"} 1',
      );
    } finally {
      service.onModuleDestroy();
    }
  });

  it("Redis 命令耗时按固定命令名记录，且注销后不再收集", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const service = new MetricsService();
    try {
      notifyRedisCommand("get", 0.003);
      notifyRedisCommand("execBatch", 0.2);
      const output = await service.metrics();

      expect(output).toContain("# TYPE redis_command_duration_seconds histogram");
      expect(output).toContain(
        'redis_command_duration_seconds_count{command="get"} 1',
      );
      expect(output).toContain(
        'redis_command_duration_seconds_count{command="execBatch"} 1',
      );

      service.onModuleDestroy();
      notifyRedisCommand("get", 1);
      const afterDestroy = await service.metrics();
      expect(afterDestroy).toContain(
        'redis_command_duration_seconds_count{command="get"} 1',
      );
    } finally {
      service.onModuleDestroy();
    }
  });

  it("Geo 归属地查询记录结果与耗时，并暴露熔断状态", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const previous = { ...GEO_LOOKUP_STATS };
    Object.assign(GEO_LOOKUP_STATS, { circuitState: "open" });
    const service = new MetricsService();

    try {
      notifyGeoLookup("success", 0.02);
      notifyGeoLookup("failure", 0.5);
      notifyGeoLookup("skipped", 0);

      const output = await service.metrics();

      expect(output).toContain(
        'external_dependency_requests_total{dependency="ip_geo",outcome="success"} 1',
      );
      expect(output).toContain(
        'external_dependency_requests_total{dependency="ip_geo",outcome="failure"} 1',
      );
      expect(output).toContain(
        'external_dependency_requests_total{dependency="ip_geo",outcome="skipped"} 1',
      );
      expect(output).toContain(
        'external_dependency_duration_seconds_count{dependency="ip_geo",outcome="failure"} 1',
      );
      // 熔断短路没有真实请求，不进入耗时直方图
      expect(output).not.toContain(
        'external_dependency_duration_seconds_count{dependency="ip_geo",outcome="skipped"}',
      );
      expect(output).toContain(
        'external_dependency_circuit_open{dependency="ip_geo"} 1',
      );
    } finally {
      service.onModuleDestroy();
      Object.assign(GEO_LOOKUP_STATS, previous);
    }
  });

  it("日志归档 Cron 指标应读取共享统计并区分 Counter/Gauge", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const previous = { ...LOG_ARCHIVE_STATS };
    const startedAtMs = Date.now() - 5_000;
    Object.assign(LOG_ARCHIVE_STATS, {
      lastSuccessTimestampSeconds: 1_700_000_000,
      lastDurationSeconds: 42.5,
      running: true,
      runningStartedAtMs: startedAtMs,
      archivedOperationRows: 12,
      archivedLoginRows: 3,
      purgedOperationRows: 7,
      purgedLoginRows: 2,
      failedRuns: 5,
      catchUpRuns: 2,
    });

    try {
      const output = await new MetricsService().metrics();

      expect(output).toContain(
        "log_archive_last_success_timestamp_seconds 1700000000",
      );
      expect(output).toContain("log_archive_last_duration_seconds 42.5");
      expect(output).toContain("log_archive_running 1");
      const runningLine = output
        .split("\n")
        .find((line) => line.startsWith("log_archive_running_duration_seconds "));
      const runningSeconds = Number(runningLine?.split(" ")[1]);
      expect(runningSeconds).toBeGreaterThanOrEqual(4);
      expect(runningSeconds).toBeLessThan(60);
      expect(output).toContain(
        "# TYPE log_archive_archived_rows_total counter",
      );
      expect(output).toContain(
        "# TYPE log_archive_purged_rows_total counter",
      );
      expect(output).toContain(
        'log_archive_archived_rows_total{domain="operation"} 12',
      );
      expect(output).toContain(
        'log_archive_archived_rows_total{domain="login"} 3',
      );
      expect(output).toContain(
        'log_archive_purged_rows_total{domain="operation"} 7',
      );
      expect(output).toContain(
        'log_archive_purged_rows_total{domain="login"} 2',
      );
      expect(output).toContain("# TYPE log_archive_failures_total counter");
      expect(output).toContain("log_archive_failures_total 5");
      expect(output).toContain(
        "# TYPE log_archive_catch_up_runs_total counter",
      );
      expect(output).toContain("log_archive_catch_up_runs_total 2");

      LOG_ARCHIVE_STATS.running = false;
      LOG_ARCHIVE_STATS.runningStartedAtMs = 0;
      const idle = await new MetricsService().metrics();
      expect(idle).toContain("log_archive_running 0");
      expect(idle).toContain("log_archive_running_duration_seconds 0");
    } finally {
      Object.assign(LOG_ARCHIVE_STATS, previous);
    }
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

  it("抓取时应刷新 Redis 运行指标", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const redis = createRedis();
    const service = new MetricsService(undefined, redis as never);

    const output = await service.metrics();

    expect(redis.info).toHaveBeenCalledTimes(1);
    expect(redis.slowlogLength).toHaveBeenCalledTimes(1);
    expect(redis.ping).toHaveBeenCalledTimes(1);
    expect(output).toContain("redis_up 1");
    expect(output).toMatch(/redis_ping_duration_seconds [0-9.e+-]+/);
    expect(output).toContain("redis_memory_used_bytes 1000");
    expect(output).toContain("redis_memory_rss_bytes 1200");
    expect(output).toContain("redis_memory_peak_bytes 1500");
    expect(output).toContain("redis_memory_max_bytes 2000");
    expect(output).toContain("redis_memory_used_ratio 0.5");
    expect(output).toContain("redis_memory_fragmentation_ratio 1.2");
    expect(output).toContain("redis_connected_clients 3");
    expect(output).toContain("# TYPE redis_rejected_connections_total counter");
    expect(output).toContain("redis_rejected_connections_total 4");
    expect(output).toContain("redis_error_replies_total 5");
    expect(output).toContain("redis_oom_errors_total 2");
    expect(output).toContain("redis_slowlog_length 7");
    expect(output).toContain("redis_rdb_last_cow_size_bytes 2048");
    expect(output).toContain("redis_aof_last_cow_size_bytes 4096");
  });

  it("归档冲突指标应读取 Redis 计数", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const redis = createRedis();
    redis.get.mockResolvedValue("3");
    const service = new MetricsService(undefined, redis as never);

    const output = await service.metrics();

    expect(redis.get).toHaveBeenCalledWith("metrics:log:archive:conflict");
    expect(output).toContain("# TYPE log_archive_conflict_total counter");
    expect(output).toContain("log_archive_conflict_total 3");
  });

  it("Redis 读取失败时标记不可达并保留上次采样", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const redis = createRedis();
    const service = new MetricsService(undefined, redis as never);

    await service.metrics();
    redis.info.mockRejectedValueOnce(new Error("redis down"));
    const output = await service.metrics();

    expect(output).toContain("redis_up 0");
    // 第一次成功采样的值仍然保留，便于区分「不可达」与「内存归零」
    expect(output).toContain("redis_memory_used_bytes 1000");
  });

  it("Redis 连接未就绪时不发命令，避免离线队列拖慢抓取", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const redis = createRedis();
    redis.getClient = () => ({ status: "reconnecting" });
    const service = new MetricsService(undefined, redis as never);

    const output = await service.metrics();

    expect(redis.info).not.toHaveBeenCalled();
    expect(redis.slowlogLength).not.toHaveBeenCalled();
    expect(output).toContain("redis_up 0");
  });

  it("未启用时不累计任何请求序列", async () => {
    vi.stubEnv("METRICS_ENABLED", "");
    const service = new MetricsService();
    service.observe("GET", "/unique-path", 404, 0.001);

    const output = await service.metrics();

    expect(output).not.toContain('route="/unique-path"');
  });

  it("429 拒绝指标按来源路由模板分组输出", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    const route = "/sys-users/:id";
    const beforeTotal = THROTTLER_REJECTED_STATS.total;
    const beforeRoute = THROTTLER_REJECTED_STATS.byRoute[route] ?? 0;
    THROTTLER_REJECTED_STATS.total = beforeTotal + 2;
    THROTTLER_REJECTED_STATS.byRoute[route] = beforeRoute + 2;
    THROTTLER_REJECTED_STATS.byRoute["/auth/login"] =
      (THROTTLER_REJECTED_STATS.byRoute["/auth/login"] ?? 0) + 1;
    try {
      const output = await new MetricsService().metrics();

      expect(output).toContain("# TYPE http_throttled_requests_total counter");
      expect(output).toContain(
        `http_throttled_requests_total{route="${route}"} ${beforeRoute + 2}`,
      );
      expect(output).toMatch(
        /http_throttled_requests_total\{route="\/auth\/login"\} \d+/,
      );
      // 429 仍然同时计入 RED 指标，可按 status="429" 聚合
      expect(output).toContain("http_requests_total");
    } finally {
      THROTTLER_REJECTED_STATS.total = beforeTotal;
      delete THROTTLER_REJECTED_STATS.byRoute[route];
      delete THROTTLER_REJECTED_STATS.byRoute["/auth/login"];
    }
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

describe("MetricsService Web Vitals", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("启用后按路由记录 LCP/INP/CLS 直方图（毫秒换算为秒）", async () => {
    vi.stubEnv("METRICS_ENABLED", "true");
    vi.stubEnv("METRICS_TOKEN", "test-token");
    const service = new MetricsService();

    expect(service.recordWebVital("lcp", "/dashboard/default", 1234)).toBe(
      true,
    );
    expect(service.recordWebVital("inp", "/system/users", 150)).toBe(true);
    expect(service.recordWebVital("cls", "/auth/login", 0.02)).toBe(true);
    expect(
      service.recordWebVital("lcp", "/dashboard/default", Number.NaN),
    ).toBe(false);
    expect(service.recordWebVital("lcp", "/dashboard/default", -1)).toBe(false);

    const output = await service.metrics();

    expect(output).toContain("# TYPE web_vitals_lcp_seconds histogram");
    expect(output).toContain("# TYPE web_vitals_inp_seconds histogram");
    expect(output).toContain("# TYPE web_vitals_cls histogram");
    expect(output).toContain(
      'web_vitals_lcp_seconds_bucket{le="1.5",route="/dashboard/default"} 1',
    );
    expect(output).toContain(
      'web_vitals_lcp_seconds_count{route="/dashboard/default"} 1',
    );
    expect(output).toContain(
      'web_vitals_inp_seconds_bucket{le="0.2",route="/system/users"} 1',
    );
    expect(output).toContain(
      'web_vitals_cls_bucket{le="0.05",route="/auth/login"} 1',
    );
  });

  it("指标端点关闭时丢弃 Web Vitals 采样", async () => {
    vi.stubEnv("METRICS_ENABLED", "");
    const service = new MetricsService();

    expect(service.recordWebVital("cls", "/auth/login", 0.01)).toBe(false);
  });
});

describe("parseRedisInfo", () => {
  it("按首个冒号切分，忽略注释与空行", () => {
    const info = parseRedisInfo(
      "# Memory\r\nused_memory:42\r\nexecutable:/data/redis-server\r\n\r\n",
    );

    expect(info["used_memory"]).toBe("42");
    expect(info["executable"]).toBe("/data/redis-server");
    expect(info["# Memory"]).toBeUndefined();
  });

  it("从 Errorstats 提取错误计数", () => {
    const info = parseRedisInfo("errorstat_OOM:count=3\r\nerrorstat_ERR:count=1");

    expect(readRedisErrorCount(info, "OOM")).toBe(3);
    expect(readRedisErrorCount(info, "ERR")).toBe(1);
    expect(readRedisErrorCount(info, "MISSING")).toBe(0);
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

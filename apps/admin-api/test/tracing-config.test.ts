import { describe, expect, it } from "vitest";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { PrismaInstrumentation } from "@prisma/instrumentation";

import {
  createTracingSdkOptions,
  shouldIgnoreIncomingTrace,
  shutdownTracing,
  startTracing,
} from "@/config/tracing";
import { resolveTracingConfig } from "@/config/tracing-env";

describe("resolveTracingConfig", () => {
  it("未配置 OTLP 端点时默认关闭", () => {
    expect(resolveTracingConfig({})).toEqual({
      enabled: false,
      serviceName: "admin-api",
      tracesEndpoint: undefined,
    });
  });

  it("空字符串端点视为未配置", () => {
    const config = resolveTracingConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: "",
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "",
      OTEL_SERVICE_NAME: "",
    });
    expect(config.enabled).toBe(false);
    expect(config.tracesEndpoint).toBeUndefined();
    expect(config.serviceName).toBe("admin-api");
  });

  it("基础端点自动追加 /v1/traces 并处理尾斜杠与基础路径", () => {
    expect(
      resolveTracingConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      }),
    ).toMatchObject({
      enabled: true,
      tracesEndpoint: "http://collector:4318/v1/traces",
    });
    expect(
      resolveTracingConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318/",
      }).tracesEndpoint,
    ).toBe("http://collector:4318/v1/traces");
    expect(
      resolveTracingConfig({
        OTEL_EXPORTER_OTLP_ENDPOINT: "https://collector.example/otlp/",
      }).tracesEndpoint,
    ).toBe("https://collector.example/otlp/v1/traces");
  });

  it("traces 专用端点优先于基础端点，服务名可覆盖", () => {
    const config = resolveTracingConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://base:4318",
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://traces:4318/custom/traces",
      OTEL_SERVICE_NAME: "  admin-api-staging  ",
    });
    expect(config).toEqual({
      enabled: true,
      serviceName: "admin-api-staging",
      tracesEndpoint: "http://traces:4318/custom/traces",
    });
  });

  it("仅配置 traces 专用端点时也启用", () => {
    const config = resolveTracingConfig({
      OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://traces:4318/v1/traces",
    });
    expect(config.enabled).toBe(true);
  });

  it("OTEL_SDK_DISABLED=true 时即使配置端点也不启用", () => {
    const config = resolveTracingConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      OTEL_SDK_DISABLED: "true",
    });
    expect(config.enabled).toBe(false);
  });

  it("非法端点或非 http(s) 协议在启动阶段拒绝", () => {
    expect(() =>
      resolveTracingConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: "not-a-url" }),
    ).toThrow("http(s) URL");
    expect(() =>
      resolveTracingConfig({ OTEL_EXPORTER_OTLP_ENDPOINT: "ftp://collector" }),
    ).toThrow("http(s) URL");
    expect(() =>
      resolveTracingConfig({
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "grpc://collector:4317",
      }),
    ).toThrow("http(s) URL");
  });

  it("OTEL_SDK_DISABLED 只接受 true/false", () => {
    expect(() =>
      resolveTracingConfig({ OTEL_SDK_DISABLED: "yes" }),
    ).toThrow();
  });
});

describe("shouldIgnoreIncomingTrace", () => {
  it("忽略健康检查与指标抓取请求", () => {
    expect(shouldIgnoreIncomingTrace("/health")).toBe(true);
    expect(shouldIgnoreIncomingTrace("/health?verbose=1")).toBe(true);
    expect(shouldIgnoreIncomingTrace("/health/live")).toBe(true);
    expect(shouldIgnoreIncomingTrace("/health/ready")).toBe(true);
    expect(shouldIgnoreIncomingTrace("/metrics")).toBe(true);
    expect(shouldIgnoreIncomingTrace("/metrics?x=1")).toBe(true);
    expect(shouldIgnoreIncomingTrace(undefined)).toBe(false);
  });

  it("业务路由正常采样", () => {
    expect(shouldIgnoreIncomingTrace("/sys-users")).toBe(false);
    expect(shouldIgnoreIncomingTrace("/healthz")).toBe(false);
    expect(shouldIgnoreIncomingTrace("/metrics-detail")).toBe(false);
  });
});

describe("createTracingSdkOptions", () => {
  it("未提供 tracesEndpoint 时应拒绝", () => {
    expect(() =>
      createTracingSdkOptions({
        enabled: false,
        serviceName: "admin-api",
        tracesEndpoint: undefined,
      }),
    ).toThrow("tracesEndpoint");
  });

  it("装配 OTLP/HTTP exporter 与 HTTP/Express/ioredis/undici/Prisma 插桩", () => {
    const config = resolveTracingConfig({
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
    });
    const options = createTracingSdkOptions(config);

    expect(options.serviceName).toBe("admin-api");
    expect(options.traceExporter).toBeInstanceOf(OTLPTraceExporter);
    expect(options.metricReaders).toEqual([]);
    expect(options.logRecordProcessors).toEqual([]);
    const instrumentations = options.instrumentations ?? [];
    expect(instrumentations).toHaveLength(5);
    expect(instrumentations[0]).toBeInstanceOf(HttpInstrumentation);
    expect(instrumentations[1]).toBeInstanceOf(ExpressInstrumentation);
    expect(instrumentations[2]).toBeInstanceOf(IORedisInstrumentation);
    expect(instrumentations[3]).toBeInstanceOf(UndiciInstrumentation);
    expect(instrumentations[4]).toBeInstanceOf(PrismaInstrumentation);
  });
});

describe("startTracing / shutdownTracing", () => {
  it("关闭配置时 startTracing 返回 undefined 且不注册 SDK", async () => {
    expect(startTracing({})).toBeUndefined();
    expect(startTracing({ OTEL_SDK_DISABLED: "true" })).toBeUndefined();
    await expect(shutdownTracing()).resolves.toBeUndefined();
  });
});

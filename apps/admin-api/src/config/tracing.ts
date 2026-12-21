/**
 * @file OpenTelemetry Node SDK 启动与关闭
 *
 * 必须在加载 express、ioredis、@prisma/client 等被插桩模块之前调用
 * startTracing()，main.ts 因此在启动追踪后才动态导入 AppModule。
 * 只启用 traces：指标继续走现有 Prometheus，日志继续走 pino。
 */

import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import {
  NodeSDK,
  type NodeSDKConfiguration,
} from "@opentelemetry/sdk-node";
import { PrismaInstrumentation } from "@prisma/instrumentation";

import {
  resolveTracingConfig,
  type ResolvedTracingConfig,
} from "./tracing-env";

/**
 * 不采样健康检查/指标抓取请求
 *
 * 与 pino autoLogging.ignore 保持一致：探针频率高、无排查价值，
 * 全部采样会制造大量无意义 span。
 */
export function shouldIgnoreIncomingTrace(url?: string): boolean {
  const path = (url ?? "").split("?")[0] ?? "";
  return path === "/health" || path.startsWith("/health/") || path === "/metrics";
}

/**
 * 构造 NodeSDK 配置
 *
 * 导出给测试验证插桩装配与 exporter 端点；只有 startTracing 才实际启动。
 */
export function createTracingSdkOptions(
  config: ResolvedTracingConfig,
): Partial<NodeSDKConfiguration> {
  if (!config.tracesEndpoint) {
    throw new Error("启用追踪时必须提供 tracesEndpoint");
  }
  return {
    serviceName: config.serviceName,
    traceExporter: new OTLPTraceExporter({ url: config.tracesEndpoint }),
    // 只启用 traces；不额外启动 OTLP metrics/logs 导出器
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) =>
          shouldIgnoreIncomingTrace(request.url),
      }),
      new ExpressInstrumentation(),
      new IORedisInstrumentation(),
      new UndiciInstrumentation(),
      new PrismaInstrumentation(),
    ],
  };
}

/** 当前进程已启动的 SDK；用于幂等启动与关闭时 flush */
let activeSdk: NodeSDK | undefined;

/**
 * 按环境变量启动 OpenTelemetry
 *
 * 未配置 OTLP 端点（或 OTEL_SDK_DISABLED=true）时返回 undefined 且不注册
 * 任何 instrumentation，本地开发与测试行为完全不变。
 *
 * @param source - 环境变量来源，默认 process.env
 * @returns 追踪句柄；未启用时为 undefined
 */
export function startTracing(
  source: NodeJS.ProcessEnv = process.env,
): { shutdown: () => Promise<void> } | undefined {
  const config = resolveTracingConfig(source);
  if (!config.enabled) return undefined;

  // 重复调用（热重载/测试）时复用已启动的 SDK，避免重复 patch 模块
  if (activeSdk) {
    const sdk = activeSdk;
    return { shutdown: () => sdk.shutdown() };
  }

  const sdk = new NodeSDK(createTracingSdkOptions(config));
  sdk.start();
  activeSdk = sdk;
  return {
    shutdown: async () => {
      if (activeSdk === sdk) activeSdk = undefined;
      await sdk.shutdown();
    },
  };
}

/**
 * 关闭当前 SDK 并 flush 尚未导出的 span
 *
 * 未启动时为无操作；可重复调用。
 */
export async function shutdownTracing(): Promise<void> {
  const sdk = activeSdk;
  if (!sdk) return;
  activeSdk = undefined;
  await sdk.shutdown();
}

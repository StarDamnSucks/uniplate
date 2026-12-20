/**
 * @file OpenTelemetry 环境变量校验与解析
 *
 * 与 env.ts 共用 tracingEnvSchema：OTEL_EXPORTER_OTLP_ENDPOINT 留空时
 * 追踪默认关闭；配置后导出 OTLP/HTTP（protobuf）到该 collector。
 * 单独成文件是因为 tracing 启动早于 AppModule 加载，不能依赖会加载
 * Prisma/ioredis 的 server-core 入口。
 */

import { z } from "zod";

/** 将空字符串环境变量视为未设置，兼容 compose 的空默认值 */
const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

/** 仅允许 http/https URL，避免把非 HTTP 地址误当 OTLP 端点 */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

const optionalOtlpUrl = z.preprocess(
  emptyToUndefined,
  z
    .string()
    .refine(isHttpUrl, "必须是合法的 http(s) URL")
    .optional(),
);

/** OpenTelemetry 环境变量 schema */
export const tracingEnvSchema = z.object({
  /**
   * OTLP 基础端点（如 http://otel-collector:4318）
   *
   * 留空即关闭追踪；SDK 会按标准在基础端点后追加 /v1/traces。
   */
  OTEL_EXPORTER_OTLP_ENDPOINT: optionalOtlpUrl,
  /** OTLP traces 专用完整端点（如 http://collector:4318/v1/traces），优先于基础端点 */
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: optionalOtlpUrl,
  /** 资源 service.name，默认 admin-api */
  OTEL_SERVICE_NAME: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1, "不能为空").optional(),
  ),
  /** 标准 OTel 总开关：true 时即使配置了端点也不启动 SDK */
  OTEL_SDK_DISABLED: z.preprocess(
    emptyToUndefined,
    z.enum(["true", "false"]).optional(),
  ),
});

/** 解析后的追踪配置 */
export interface ResolvedTracingConfig {
  /** 是否启动 NodeSDK（端点已配置且未被显式禁用） */
  enabled: boolean;
  /** 资源 service.name */
  serviceName: string;
  /** 传给 OTLPTraceExporter 的完整 traces URL；未配置时为 undefined */
  tracesEndpoint: string | undefined;
}

/**
 * 按 OTLP 规范把基础端点拼成 /v1/traces 完整地址
 *
 * 与官方 exporter 的环境变量处理保持一致：无尾斜杠时先补斜杠再追加
 * v1/traces，保留基础路径（如 /otlp）。
 */
function appendTracesPath(base: string): string {
  const url = new URL(base);
  const basePath = url.pathname.endsWith("/")
    ? url.pathname
    : `${url.pathname}/`;
  url.pathname = `${basePath}v1/traces`;
  return url.toString();
}

/**
 * 解析 OpenTelemetry 配置
 *
 * @param source - 环境变量来源，默认 process.env
 * @returns 是否启用、服务名与完整 traces 端点
 * @throws 端点不是合法 http(s) URL 或 SDK 开关非法时抛出错误
 */
export function resolveTracingConfig(
  source: NodeJS.ProcessEnv = process.env,
): ResolvedTracingConfig {
  const parsed = tracingEnvSchema.parse(source);
  const explicitEndpoint = parsed.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
  const baseEndpoint = parsed.OTEL_EXPORTER_OTLP_ENDPOINT;

  let tracesEndpoint: string | undefined;
  if (explicitEndpoint) {
    tracesEndpoint = new URL(explicitEndpoint).toString();
  } else if (baseEndpoint) {
    tracesEndpoint = appendTracesPath(baseEndpoint);
  }

  return {
    enabled:
      parsed.OTEL_SDK_DISABLED !== "true" && tracesEndpoint !== undefined,
    serviceName: parsed.OTEL_SERVICE_NAME ?? "admin-api",
    tracesEndpoint,
  };
}

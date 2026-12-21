/**
 * @file 登录 IP 归属地解析
 *
 * - 本机/内网/保留地址直接返回中文标签，无需外部依赖
 * - 公网地址可通过 IP_GEO_API_URL 配置外部 Geo API（URL 中用 {ip} 占位）
 *   期望响应 JSON 包含 country / regionName / city 字段（兼容 ip-api.com 格式）
 * - 未配置或请求失败时返回空字符串，不影响登录流程
 * - 一旦配置 IP_GEO_API_URL，公网客户端 IP 会发送给该第三方服务；默认不配置，
 *   部署方应评估隐私政策、接收方与跨境传输后再启用
 */

import { BlockList, isIP } from "node:net";
import { CircuitBreaker, type CircuitState } from "@uniplate/server-core";

/**
 * 非公网网段（IANA 特殊用途地址）
 *
 * 命中后不再外发查询；IPv4 映射地址（::ffff:a.b.c.d）由 net.BlockList 按 IPv4 规则匹配。
 */
const NON_PUBLIC_RANGES: ReadonlyArray<
  readonly [network: string, prefix: number, type: "ipv4" | "ipv6"]
> = [
  // IPv4
  ["0.0.0.0", 8, "ipv4"], // 本网络
  ["10.0.0.0", 8, "ipv4"], // 私有
  ["100.64.0.0", 10, "ipv4"], // 运营商级 NAT
  ["127.0.0.0", 8, "ipv4"], // 回环
  ["169.254.0.0", 16, "ipv4"], // 链路本地
  ["172.16.0.0", 12, "ipv4"], // 私有
  ["192.0.0.0", 24, "ipv4"], // IETF 协议保留
  ["192.0.2.0", 24, "ipv4"], // 文档示例
  ["192.88.99.0", 24, "ipv4"], // 6to4 中继（已废弃）
  ["192.168.0.0", 16, "ipv4"], // 私有
  ["198.18.0.0", 15, "ipv4"], // 基准测试
  ["198.51.100.0", 24, "ipv4"], // 文档示例
  ["203.0.113.0", 24, "ipv4"], // 文档示例
  ["224.0.0.0", 4, "ipv4"], // 组播
  ["240.0.0.0", 4, "ipv4"], // 保留（含广播地址）
  // IPv6
  ["::", 128, "ipv6"], // 未指定
  ["::1", 128, "ipv6"], // 回环
  ["100::", 64, "ipv6"], // 丢弃前缀
  ["2001::", 23, "ipv6"], // IETF 协议分配（含 Teredo）
  ["2001:db8::", 32, "ipv6"], // 文档示例
  ["fc00::", 7, "ipv6"], // 唯一本地
  ["fe80::", 10, "ipv6"], // 链路本地
  ["ff00::", 8, "ipv6"], // 组播
];

/** 预构建的网段匹配表 */
const nonPublicRanges = (() => {
  const list = new BlockList();
  for (const [network, prefix, type] of NON_PUBLIC_RANGES) {
    list.addSubnet(network, prefix, type);
  }
  return list;
})();

/** IP 分类：非法地址 / 非公网 / 公网 */
type IpKind = "invalid" | "non-public" | "public";

/**
 * 判断 IP 地址类型
 *
 * 非法地址单独归类，调用方据此避免把无法识别的字符串发给第三方。
 */
function classifyIp(ip: string): IpKind {
  const version = isIP(ip);
  if (version === 0) return "invalid";

  try {
    const matched = nonPublicRanges.check(
      ip,
      version === 4 ? "ipv4" : "ipv6",
    );
    return matched ? "non-public" : "public";
  } catch {
    return "invalid";
  }
}

/**
 * 解析无需外部服务的本机/内网/保留地址
 *
 * @returns 命中时返回中文标签；公网地址返回 null；空串或非法地址返回空字符串
 */
export function getStaticIpLocation(ip: string): string | null {
  const normalized = ip.trim().toLowerCase();
  if (!normalized) return "";

  // 兼容 ::ffff:127.0.0.1 这类 IPv4 映射写法
  const bare = normalized.replace(/^::ffff:/, "");
  if (bare === "::1" || bare === "127.0.0.1") {
    return "本机";
  }

  const kind = classifyIp(normalized);
  if (kind === "invalid") return "";
  if (kind === "non-public") return "内网";

  return null;
}

/** Geo API 熔断默认连续失败阈值 */
export const GEO_CIRCUIT_FAILURE_THRESHOLD = 5;

/** Geo API 熔断默认冷却时间（毫秒） */
export const GEO_CIRCUIT_COOLDOWN_MS = 30_000;

/** 单次 Geo 查询结果（skipped 表示被熔断短路，未发起请求） */
export type GeoLookupOutcome = "success" | "failure" | "skipped";

/** Geo 查询的进程内统计，供 /metrics 读取 */
export interface GeoLookupStats {
  /** 当前熔断状态 */
  circuitState: CircuitState;
  /** 实际发起的查询数（成功 + 失败） */
  attempts: number;
  /** 失败次数（网络错误、非 2xx 或响应非法） */
  failures: number;
  /** 因熔断打开而未发起的查询数 */
  skipped: number;
}

/**
 * 全局共享的 Geo 查询统计
 *
 * 查询逻辑在 system-core、指标导出在 admin-api，用模块级对象共享
 * （与 LOGIN_LOG_STATS 同一模式）。
 */
export const GEO_LOOKUP_STATS: GeoLookupStats = {
  circuitState: "closed",
  attempts: 0,
  failures: 0,
  skipped: 0,
};

/** Geo 查询观测回调（指标服务注册，system-core 不依赖 prom-client） */
export type GeoLookupObserver = (
  outcome: GeoLookupOutcome,
  durationSeconds: number,
) => void;

const geoLookupObservers = new Set<GeoLookupObserver>();

/**
 * 注册 Geo 查询观测器
 *
 * @param observer - 每次查询结束后回调
 * @returns 注销函数
 */
export function registerGeoLookupObserver(
  observer: GeoLookupObserver,
): () => void {
  geoLookupObservers.add(observer);
  return () => {
    geoLookupObservers.delete(observer);
  };
}

/**
 * 通知全部 Geo 查询观测器
 *
 * 单个观测器异常不影响查询本身。
 *
 * @param outcome - 查询结果
 * @param durationSeconds - 请求耗时（秒，短路时为 0）
 */
export function notifyGeoLookup(
  outcome: GeoLookupOutcome,
  durationSeconds: number,
): void {
  const safeDuration =
    Number.isFinite(durationSeconds) && durationSeconds >= 0
      ? durationSeconds
      : 0;
  for (const observer of geoLookupObservers) {
    try {
      observer(outcome, safeDuration);
    } catch {
      // 指标观测失败不影响登录日志写入
    }
  }
}

/**
 * 解析非负整数环境变量
 *
 * @param raw - 原始值
 * @param fallback - 未设置或非法时的回退值
 * @param allowZero - 是否允许 0
 * @returns 归一化后的整数
 */
function resolvePositiveInt(
  raw: string | undefined,
  fallback: number,
  allowZero = false,
): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < (allowZero ? 0 : 1)) return fallback;
  return Math.floor(value);
}

/**
 * 按环境变量创建 Geo API 熔断器
 *
 * @param env - 环境变量来源（便于测试）
 * @returns 熔断器实例
 */
export function createGeoCircuitBreaker(
  env: NodeJS.ProcessEnv = process.env,
): CircuitBreaker {
  return new CircuitBreaker({
    failureThreshold: resolvePositiveInt(
      env["IP_GEO_CIRCUIT_FAILURES"],
      GEO_CIRCUIT_FAILURE_THRESHOLD,
    ),
    cooldownMs: resolvePositiveInt(
      env["IP_GEO_CIRCUIT_COOLDOWN_MS"],
      GEO_CIRCUIT_COOLDOWN_MS,
      true,
    ),
  });
}

/** 进程级共享熔断器（首次查询时惰性创建并读取环境变量） */
let defaultGeoCircuit: CircuitBreaker | undefined;

/**
 * 取得进程级共享熔断器
 *
 * @returns 共享熔断器
 */
function getGeoCircuit(): CircuitBreaker {
  defaultGeoCircuit ??= createGeoCircuitBreaker();
  return defaultGeoCircuit;
}

/** 查询依赖（测试可注入独立熔断器，避免共享状态互相影响） */
export interface GeoLookupOptions {
  /** 熔断器；默认进程级共享实例 */
  breaker?: CircuitBreaker;
}

/**
 * 记录一次查询结果：更新共享统计并通知指标观测器
 *
 * @param breaker - 本次使用的熔断器
 * @param outcome - 查询结果
 * @param durationMs - 请求耗时（毫秒）
 */
function recordGeoLookup(
  breaker: CircuitBreaker,
  outcome: GeoLookupOutcome,
  durationMs: number,
): void {
  GEO_LOOKUP_STATS.circuitState = breaker.currentState;
  if (outcome === "skipped") {
    GEO_LOOKUP_STATS.skipped += 1;
  } else {
    GEO_LOOKUP_STATS.attempts += 1;
  }
  if (outcome === "failure") GEO_LOOKUP_STATS.failures += 1;
  notifyGeoLookup(outcome, durationMs / 1000);
}

/**
 * 查询 IP 归属地
 *
 * 本机/内网/保留地址直接返回；仅公网地址且配置了 IP_GEO_API_URL 时才发起请求。
 * 外部请求受熔断保护：连续失败后短路，冷却期结束只放行一个探测。
 *
 * @param ip - 客户端 IP
 * @param options - 可注入的熔断器（测试用）
 * @returns 归属地摘要；失败或短路时为空字符串
 */
export async function lookupIpLocation(
  ip: string,
  options: GeoLookupOptions = {},
): Promise<string> {
  const staticLocation = getStaticIpLocation(ip);
  if (staticLocation !== null) return staticLocation;

  const template = process.env["IP_GEO_API_URL"]?.trim();
  if (!template || !template.includes("{ip}")) return "";

  const breaker = options.breaker ?? getGeoCircuit();
  if (!breaker.tryAcquire()) {
    recordGeoLookup(breaker, "skipped", 0);
    return "";
  }

  const startedAt = performance.now();
  /** 记录失败并返回统一的空结果 */
  const fail = (): string => {
    breaker.recordFailure();
    recordGeoLookup(breaker, "failure", performance.now() - startedAt);
    return "";
  };

  try {
    const url = template.replace("{ip}", encodeURIComponent(ip));
    const response = await fetch(url, {
      signal: AbortSignal.timeout(1500),
      // 不跟随重定向：避免第三方被攻陷后把请求引向内网
      redirect: "manual",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return fail();

    // 限制响应体大小，避免恶意/异常响应造成内存放大
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > 8 * 1024) return fail();
    const text = await response.text();
    if (text.length > 8 * 1024) return fail();
    const data = JSON.parse(text) as Record<string, unknown>;
    const parts = [data["country"], data["regionName"], data["city"]]
      .filter(
        (value): value is string =>
          typeof value === "string" && value.trim().length > 0,
      )
      .map((value) => value.trim());

    breaker.recordSuccess();
    recordGeoLookup(breaker, "success", performance.now() - startedAt);
    return parts.join(" ").slice(0, 255);
  } catch {
    return fail();
  }
}

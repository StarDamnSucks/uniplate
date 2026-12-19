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

/**
 * 查询 IP 归属地
 *
 * 本机/内网/保留地址直接返回；仅公网地址且配置了 IP_GEO_API_URL 时才发起请求。
 */
export async function lookupIpLocation(ip: string): Promise<string> {
  const staticLocation = getStaticIpLocation(ip);
  if (staticLocation !== null) return staticLocation;

  const template = process.env["IP_GEO_API_URL"]?.trim();
  if (!template || !template.includes("{ip}")) return "";

  try {
    const url = template.replace("{ip}", encodeURIComponent(ip));
    const response = await fetch(url, {
      signal: AbortSignal.timeout(1500),
      // 不跟随重定向：避免第三方被攻陷后把请求引向内网
      redirect: "manual",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return "";

    // 限制响应体大小，避免恶意/异常响应造成内存放大
    const contentLength = Number(response.headers.get("content-length") ?? "0");
    if (contentLength > 8 * 1024) return "";
    const text = await response.text();
    if (text.length > 8 * 1024) return "";
    const data = JSON.parse(text) as Record<string, unknown>;
    const parts = [data["country"], data["regionName"], data["city"]]
      .filter(
        (value): value is string =>
          typeof value === "string" && value.trim().length > 0,
      )
      .map((value) => value.trim());

    return parts.join(" ").slice(0, 255);
  } catch {
    return "";
  }
}

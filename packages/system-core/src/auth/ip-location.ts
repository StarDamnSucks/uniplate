/**
 * @file 登录 IP 归属地解析
 *
 * - 本机/内网地址直接返回中文标签，无需外部依赖
 * - 公网地址可通过 IP_GEO_API_URL 配置外部 Geo API（URL 中用 {ip} 占位）
 *   期望响应 JSON 包含 country / regionName / city 字段（兼容 ip-api.com 格式）
 * - 未配置或请求失败时返回空字符串，不影响登录流程
 */

/** 私网 IPv4 判断 */
function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) {
    return false;
  }

  const [a, b] = parts;
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/**
 * 解析无需外部服务的本机/内网地址
 *
 * @returns 命中时返回中文标签，公网地址返回 null
 */
export function getStaticIpLocation(ip: string): string | null {
  const normalized = ip.trim().toLowerCase().replace(/^::ffff:/, "");
  if (!normalized) return "";

  if (normalized === "::1" || normalized === "127.0.0.1") {
    return "本机";
  }
  if (isPrivateIpv4(normalized)) {
    return "内网";
  }
  if (
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("fe80")
  ) {
    return "内网";
  }

  return null;
}

/**
 * 查询 IP 归属地
 *
 * 本机/内网直接返回；公网地址按 IP_GEO_API_URL 配置异步查询。
 */
export async function lookupIpLocation(ip: string): Promise<string> {
  const staticLocation = getStaticIpLocation(ip);
  if (staticLocation !== null) return staticLocation;

  const template = process.env.IP_GEO_API_URL?.trim();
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
    const parts = [data.country, data.regionName, data.city]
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

/**
 * @file 客户端 IP 地址获取工具
 *
 * 统一从请求的 `ip` 读取客户端地址（Express 的 `req.ip` 满足该结构）：
 * - 未配置受信代理时，`req.ip` 为直连 socket 地址，客户端无法伪造；
 * - 配置 `TRUST_PROXY` 后，Express 会按受信代理链解析 X-Forwarded-For。
 *
 * 不要直接读取 X-Forwarded-For / X-Real-IP / CF-Connecting-IP：
 * 这些请求头在未校验代理来源时可被任意客户端伪造，污染登录日志与操作日志。
 */
import ipaddr from "ipaddr.js";

/** 获取客户端 IP 所需的最小请求结构 */
export interface ClientIpRequest {
  ip?: string | undefined;
  socket?: { remoteAddress?: string | null | undefined } | undefined;
}

/**
 * 获取客户端 IP 地址
 *
 * @param request - 含 ip/socket 的请求对象
 * @returns 客户端 IP 地址，获取失败时返回 '0.0.0.0'
 */
export function getClientIp(request: ClientIpRequest): string {
  const ip = request.ip || request.socket?.remoteAddress || "0.0.0.0";
  // 双栈监听下 IPv4 客户端会是 ::ffff:a.b.c.d，落库/对账前统一为 IPv4
  return ip.replace(/^::ffff:/, "");
}

/**
 * 归一化限流桶使用的客户端 IP
 *
 * 与 `@nestjs/throttler` 的默认口径保持一致：IPv4 原样；IPv4-mapped IPv6
 * 还原为 IPv4；IPv6 合并到 /64 前缀（同一终端轮换地址仍共用配额）；
 * loopback 保持 `::1`。无法解析的值原样返回，交给上层按普通字符串处理。
 *
 * @param ip - 原始客户端 IP（来自 req.ip / getClientIp）
 * @returns 限流桶使用的 IP 字符串
 */
export function normalizeThrottleClientIp(ip: string): string {
  if (!ip || !ipaddr.isValid(ip)) return ip;
  const address = ipaddr.process(ip);
  if (address.kind() === "ipv4") return address.toString();
  if (address.toString() === "::1") return "::1";
  const bytes = address.toByteArray();
  // 只保留前 64 位（8 字节），其余清零得到 /64 网络前缀
  const network = new ipaddr.IPv6(
    bytes.map((byte, index) => (index < 8 ? byte : 0)),
  );
  return `${network.toRFC5952String()}/64`;
}

/**
 * @file 限流 tracker 的用户身份解析
 *
 * 限流口径（issue #413）：
 * - 携带合法 Access Token 的请求按 `user:<userId>` 计数，同一出口 IP 后的
 *   不同用户互不挤占配额；
 * - 匿名请求（登录、刷新、健康检查等）与 Token 无效的请求按客户端 IP 计数。
 *
 * 限流守卫排在 JwtAuthGuard 之前（先限流再验签），因此这里只用 JwtService
 * 做本地验签（不查 Redis/DB、不写 req.user）。必须验签而不是只解码 payload：
 * 否则攻击者可以伪造任意 sub 把配额打到别人的用户桶上。验签失败、过期、
 * Refresh Token 或带 jti 的 Token 一律退回 IP 桶。
 */
import { Injectable } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import {
  getClientIp,
  normalizeThrottleClientIp,
  type ClientIpRequest,
} from "@uniplate/server-core";
import { extractBearerToken } from "./bearer-token";
import type { HttpHeaders } from "./http-context";

/** 限流 tracker 需要的最小请求结构 */
export interface ThrottleTrackerRequest extends ClientIpRequest {
  headers: HttpHeaders;
}

/** 验签后只读取身份判定所需的声明 */
interface AccessTokenClaims {
  sub?: unknown;
  tokenType?: unknown;
  jti?: unknown;
}

/**
 * 把一次请求解析为限流桶的 tracker 字符串
 *
 * 只决定「算到哪个桶」，不做授权判定；真正的认证仍由 JwtAuthGuard 完成。
 */
@Injectable()
export class ThrottlerIdentityService {
  constructor(private readonly jwtService: JwtService) {}

  /**
   * 解析一次请求的限流 tracker
   *
   * @param req - 当前请求
   * @returns `user:<userId>`（合法 Access Token）或 `ip:<归一化客户端 IP>`
   */
  resolveTracker(req: ThrottleTrackerRequest): string {
    const userId = this.resolveUserId(req);
    if (userId) return `user:${userId}`;
    // 与 @nestjs/throttler 默认口径一致：IPv6 按 /64 前缀合并，避免换地址绕过
    return `ip:${normalizeThrottleClientIp(getClientIp(req))}`;
  }

  /**
   * 从合法 Access Token 解析用户 ID
   *
   * @param req - 当前请求
   * @returns 用户 ID；无 Token、验签失败或不是 Access Token 时为 null
   */
  resolveUserId(req: { headers: HttpHeaders }): string | null {
    const token = extractBearerToken(req);
    if (!token) return null;
    try {
      // JwtModule 的 verifyOptions 已固定算法、issuer、audience 与密钥
      const payload = this.jwtService.verify<AccessTokenClaims>(token);
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        return null;
      }
      // 与 JwtStrategy.validate 保持一致：Refresh Token（带 jti 或 tokenType
      // 不是 access）不能当成 Access Token 计入用户桶
      if (
        payload.jti ||
        (payload.tokenType !== undefined && payload.tokenType !== "access")
      ) {
        return null;
      }
      return payload.sub;
    } catch {
      return null;
    }
  }
}

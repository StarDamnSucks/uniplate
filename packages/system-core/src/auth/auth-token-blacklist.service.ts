/**
 * @file Token 黑名单服务
 *
 * 负责将登出后的 Access Token 加入 Redis 黑名单，
 * 防止登出后的 Token 被继续使用（纵深防御）。
 *
 * 从 AuthTokenService 中剥离，遵循单一职责原则。
 */

import { Injectable, Logger } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import * as crypto from "crypto";
import { RedisService } from "@uniplate/server-core";
import { REDIS_KEYS, CACHE_TTL } from "@uniplate/server-core";

@Injectable()
export class AuthTokenBlacklistService {
  private readonly logger = new Logger(AuthTokenBlacklistService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly redis: RedisService,
  ) {}

  /**
   * 将 Access Token 加入黑名单
   *
   * 登出时间接调用。
   * Token 以 SHA-256 哈希形式存储，避免在 Redis 中保存原始 Token。
   *
   * TTL 精确取 Token 的剩余寿命（exp - now），不加抖动：黑名单必须覆盖到
   * Token 自然过期的时刻，提前过期会让登出的 Token 重新可用。
   * CACHE_TTL.TOKEN_BLACKLIST 只在无法解析 exp 时兜底。
   *
   * @param accessToken - 原始 Access Token
   */
  async blacklistAccessToken(accessToken: string): Promise<void> {
    // 必须验签后才能信任 exp：登出接口可被匿名调用，只 decode 的话伪造
    // Token 可写入几乎永不过期的黑名单 key。ignoreExpiration 是因为
    // 登出时 AT 可能刚过期，过期与否由下方 ttl>0 判断，不影响验签本身；
    // 算法/issuer/audience/secret 沿用 JwtModule 固定的 verifyOptions。
    let decoded: { exp?: unknown; jti?: unknown; tokenType?: unknown } | null;
    try {
      decoded = this.jwtService.verify(accessToken, {
        ignoreExpiration: true,
      });
    } catch {
      // 伪造/损坏的 Token 不写入黑名单，也不打 error（避免日志污染）
      return;
    }
    if (!decoded || typeof decoded !== "object") return;
    // 与 JwtStrategy/verifyAccessToken 一致：Refresh Token 不进 AT 黑名单；
    // 兼容升级前未携带 tokenType 的 Access Token。
    if (
      decoded.jti ||
      (decoded.tokenType !== undefined && decoded.tokenType !== "access")
    ) {
      return;
    }

    // 优先用 Token 自身的剩余寿命：固定上限一旦小于 Access Token 有效期，
    // 登出的 Token 会在黑名单过期后继续可用（调大有效期时尤其危险）。
    const ttl =
      typeof decoded.exp === "number"
        ? decoded.exp - Math.floor(Date.now() / 1000)
        : CACHE_TTL.TOKEN_BLACKLIST;
    if (!(ttl > 0)) return;

    try {
      const tokenHash = this.hashToken(accessToken);
      await this.redis.set(
        `${REDIS_KEYS.AUTH_BLACKLIST}${tokenHash}`,
        "1",
        ttl,
      );
    } catch (error) {
      // 黑名单属于安全存储，Redis 故障必须显式告警（当前仍降级放行）
      this.logger.error("Token 黑名单写入失败", (error as Error).message);
    }
  }

  /**
   * 查询 Access Token 是否已在黑名单中
   *
   * 读取失败时不吞异常，由调用方决定是否降级；登出撤销会话属于
   * 安全敏感路径，无法确认未拉黑时应拒绝撤销，避免旧 Token 踢掉当前会话。
   *
   * @param accessToken - 原始 Access Token
   * @returns true 表示已拉黑
   */
  async isAccessTokenBlacklisted(accessToken: string): Promise<boolean> {
    const tokenHash = this.hashToken(accessToken);
    const value = await this.redis.get(
      `${REDIS_KEYS.AUTH_BLACKLIST}${tokenHash}`,
    );
    return value !== null;
  }

  /**
   * 计算 Token 的 SHA-256 哈希值
   *
   * 用于 Token 黑名单存储，避免在 Redis 中保存原始 Token。
   *
   * @param token - 原始 Token 字符串
   * @returns 64 位十六进制哈希字符串
   */
  hashToken(token: string): string {
    return crypto.createHash("sha256").update(token).digest("hex");
  }
}

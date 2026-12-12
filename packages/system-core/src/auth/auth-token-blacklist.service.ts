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
   * @param accessToken - 原始 Access Token
   */
  async blacklistAccessToken(accessToken: string): Promise<void> {
    try {
      const decoded = this.jwtService.decode(accessToken) as {
        exp?: number;
      } | null;
      if (decoded?.exp) {
        const remainingTtl = decoded.exp - Math.floor(Date.now() / 1000);
        if (remainingTtl > 0) {
          const tokenHash = this.hashToken(accessToken);
          await this.redis.set(
            `${REDIS_KEYS.AUTH_BLACKLIST}${tokenHash}`,
            "1",
            Math.min(remainingTtl, CACHE_TTL.TOKEN_BLACKLIST),
          );
        }
      }
    } catch (error) {
      // 黑名单属于安全存储，Redis 故障必须显式告警（当前仍降级放行）
      this.logger.error("Token 黑名单写入失败", (error as Error).message);
    }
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

/**
 * @file Token Rotation 检测服务
 *
 * 负责 Refresh Token Rotation 的原子检测与存储，
 * 防止 Refresh Token 被重用（Reuse Detection）。
 *
 * 从 AuthTokenService 中剥离，遵循单一职责原则。
 */

import { Injectable, UnauthorizedException, Logger } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import { PrismaService } from "@uniplate/server-core";
import { RedisService } from "@uniplate/server-core";
import { REDIS_KEYS } from "@uniplate/contracts";
import { REFRESH_TOKEN_TTL } from "./auth.constants";

@Injectable()
export class AuthTokenRotationService {
  private readonly logger = new Logger(AuthTokenRotationService.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Refresh Token Rotation 检测
   *
   * 数据库中的 refreshTokenHash 是唯一权威状态：调用方在进入本方法前
   * 已确认请求 Token 与数据库当前 hash 匹配。
   *
   * - Redis key 缺失（-2，重启/驱逐）：按当前 jti 重建，允许合法刷新；
   * - jti 漂移（-1）：若数据库仍是当前 Token，说明 Redis 状态过期，重建即可；
   *   只有数据库已换成新 Token 时才拒绝旧请求，且绝不撤销新会话。
   * - Redis 不可用：降级跳过，仅依赖数据库 hash 校验。
   *
   * 使用 jti 而非 iat，避免同一秒内多次轮换因 iat 相同而无法区分。
   *
   * @param userId - 用户ID
   * @param payloadJti - 当前 Refresh Token 的 jti 值
   * @param expectedHash - 本次请求校验通过的 refreshTokenHash
   * @returns 检测结果，{ valid: true } 或 { valid: false, reason: string }
   */
  async verifyRotation(
    userId: bigint,
    payloadJti?: string,
    expectedHash?: string,
  ): Promise<{ valid: boolean; reason?: string }> {
    const rotationKey = `${REDIS_KEYS.AUTH_REFRESH_JTI}${userId}`;
    try {
      const luaScript = `
        local storedJti = redis.call('GET', KEYS[1])
        if not storedJti then
          return -2  -- Redis key 已过期，状态不一致，要求重新登录
        end
        if ARGV[1] and storedJti ~= ARGV[1] then
          return -1  -- jti 不匹配，检测到 Token 重用
        end
        redis.call('SETEX', KEYS[1], ARGV[2], ARGV[1])
        return 0   -- 正常更新
      `;
      const newJti = payloadJti ? String(payloadJti) : "";
      const result = (await this.redis
        .getClient()
        .eval(
          luaScript,
          1,
          rotationKey,
          newJti,
          String(REFRESH_TOKEN_TTL),
        )) as number;

      const rebuildRotationKey = async () => {
        if (!newJti) return;
        try {
          await this.redis.set(rotationKey, newJti, REFRESH_TOKEN_TTL);
        } catch {
          // Redis 写入失败时保持降级行为，下次刷新会再次尝试重建
        }
      };

      if (result === -1) {
        // 请求 Token 已通过数据库 hash 校验，先确认数据库是否仍持有该 Token
        const current = expectedHash
          ? await this.prisma.sysUser.findUnique({
              where: { userId },
              select: { refreshTokenHash: true },
            })
          : null;
        const currentHash = current?.refreshTokenHash ?? null;

        if (expectedHash && currentHash === expectedHash) {
          // 数据库仍是当前 Token，说明只是 Redis 状态漂移，重建后允许刷新
          await rebuildRotationKey();
          this.logger.warn(
            `Rotation 状态漂移，已重建 Redis 状态（用户 ${userId}）`,
          );
          return { valid: true };
        }

        if (!expectedHash) {
          return { valid: false, reason: "令牌已失效，请重新登录" };
        }

        // 数据库已换成新 Token：拒绝旧请求，但不撤销新会话。
        // 这里只可能是「校验哈希 → Rotation 检测」之间的并发轮换：
        // 请求携带的 Token 刚刚通过了数据库哈希校验，撤销会误伤刚成功
        // 的并发刷新。真正的复用（哈希已不匹配）在 AuthService 中处理。
        this.logger.warn(
          `检测到旧 Refresh Token 请求，用户 ${userId} 已有新会话，拒绝旧请求`,
        );
        return { valid: false, reason: "令牌已失效，请重新登录" };
      }
      if (result === -2) {
        // Redis 重启/驱逐导致 key 丢失，按当前会话重建，不应强制重新登录
        await rebuildRotationKey();
        this.logger.warn(
          `Rotation key 缺失，已根据当前会话重建（用户 ${userId}）`,
        );
        return { valid: true };
      }
      return { valid: true };
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      // Redis 不可用：降级跳过 Rotation 检测，仅依靠数据库中的 refreshTokenHash 校验
      this.logger.error(
        `Redis 不可用，Token Rotation 检测降级跳过（用户 ${userId}）`,
        error instanceof Error ? error.message : String(error),
      );
      return { valid: true };
    }
  }

  /**
   * 存储 Refresh Token 的 jti 到 Redis（用于 Rotation 检测）
   *
   * @param userId - 用户ID
   * @param refreshToken - 原始 Refresh Token（从中解码 jti）
   */
  async storeRotationJti(userId: bigint, refreshToken: string): Promise<void> {
    const rtPayload = this.jwtService.decode(refreshToken) as {
      jti?: string;
      fam?: string;
    } | null;
    if (rtPayload?.jti) {
      try {
        await this.redis.set(
          `${REDIS_KEYS.AUTH_REFRESH_JTI}${userId}`,
          rtPayload.jti,
          REFRESH_TOKEN_TTL,
        );
        if (rtPayload.fam) {
          await this.redis.set(
            `${REDIS_KEYS.AUTH_REFRESH_FAMILY}${userId}`,
            rtPayload.fam,
            REFRESH_TOKEN_TTL,
          );
        }
      } catch {
        // Redis 写入失败不影响主流程
      }
    }
  }

  /**
   * 判断一个「JWT 合法但哈希已不是当前值」的 Refresh Token 是否属于复用
   *
   * 单会话策略下数据库只保存当前会话的哈希，无法直接区分：
   * - 当前 token family 内的旧 Token 被重放（攻击者复用，应吊销会话）；
   * - 已被新登录取代的旧 family 的 Token 被重放（只是过期会话，不能
   *   据此把用户刚建立的新会话踢下线，否则旧 Token 就成了 DoS 工具）。
   *
   * Redis 中保存当前 family 标识；family 不一致时判定为非复用。
   * family 状态缺失（Redis 重启/不可用/旧版本 Token）时保守判定为复用。
   *
   * @param userId - 用户 ID
   * @param payloadJti - 请求携带的 Refresh Token jti
   * @param payloadFamily - 请求携带的 Refresh Token family
   * @returns { reuse: true } 表示应吊销当前会话
   */
  async detectReuse(
    userId: bigint,
    payloadJti?: string,
    payloadFamily?: string,
  ): Promise<{ reuse: boolean }> {
    if (!payloadJti) return { reuse: true };
    try {
      const currentFamily = await this.redis.get(
        `${REDIS_KEYS.AUTH_REFRESH_FAMILY}${userId}`,
      );
      if (currentFamily && payloadFamily && currentFamily !== payloadFamily) {
        return { reuse: false };
      }
      return { reuse: true };
    } catch (error) {
      this.logger.error(
        `复用检测读取 family 状态失败，按复用处理（用户 ${userId}）`,
        error instanceof Error ? error.message : String(error),
      );
      return { reuse: true };
    }
  }

  /**
   * 清除 Rotation 检测 key
   *
   * @param userId - 用户ID
   */
  async clearRotationKey(userId: number | bigint | string): Promise<void> {
    try {
      await this.redis.del(`${REDIS_KEYS.AUTH_REFRESH_JTI}${userId}`);
      await this.redis.del(`${REDIS_KEYS.AUTH_REFRESH_FAMILY}${userId}`);
    } catch {
      // Redis 操作失败不影响主流程
    }
  }
}

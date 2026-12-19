/**
 * @file 日志归档互斥锁
 *
 * 归档与归档表清理共用同一把 Redis 锁：两者都读写归档表，串行执行避免
 * 并发扫描与写入放大。锁带续期，Redis 故障时按配置降级为不加锁执行。
 */

import { randomUUID } from "node:crypto";

import { ConflictException, Logger } from "@nestjs/common";
import { ERROR_CODES, REDIS_KEYS } from "@uniplate/contracts";
import { getLogEnv, RedisService } from "@uniplate/server-core";

/** 归档锁的持有凭证：只暴露释放方法，续期由锁服务内部管理 */
export interface LogArchiveLockGuard {
  release: () => Promise<void>;
}

/** 获取归档锁的参数 */
export interface LogArchiveLockOptions {
  /** 单批条数（用于估算锁 TTL） */
  batchSize: number;
  /** 单轮最大批次（用于估算锁 TTL） */
  maxBatches: number;
  /** 锁被占用时抛 409，而不是静默跳过 */
  throwOnBusy: boolean;
}

export class LogArchiveLockService {
  private readonly logger = new Logger(LogArchiveLockService.name);

  /** 归档互斥锁 key（多副本共享） */
  static readonly LOCK_KEY = REDIS_KEYS.LOG_ARCHIVE_LOCK;

  /** 锁的基础 TTL（秒），实际 TTL 按批量估算后取更大值 */
  static readonly LOCK_TTL_SECONDS = 600;

  constructor(private readonly redis: RedisService) {}

  /** 锁续期间隔：TTL 的 1/3，最短 1 秒 */
  private static renewIntervalMs(ttlSeconds: number): number {
    return Math.max(1000, Math.floor((ttlSeconds * 1000) / 3));
  }

  /**
   * 获取归档互斥锁并启动续期
   *
   * @param options - 批量配置与锁被占用时的策略
   * @returns 成功时返回 `release`；按策略跳过时返回 null
   */
  async acquire(
    options: LogArchiveLockOptions,
  ): Promise<LogArchiveLockGuard | null> {
    // 锁 TTL 按单轮最大批量估算，避免极端配置下锁提前过期导致双实例并发。
    const lockTtlSeconds = Math.min(
      3600,
      Math.max(
        LogArchiveLockService.LOCK_TTL_SECONDS,
        Math.ceil((options.batchSize * options.maxBatches) / 1000),
      ),
    );
    const lock = await this.acquireLock(lockTtlSeconds);
    if (!lock) {
      if (options.throwOnBusy) {
        throw new ConflictException({
          code: ERROR_CODES.LOG_CONFLICT,
          message: "日志归档任务正在运行，请稍后重试",
        });
      }
      this.logger.warn("日志归档任务已在运行，跳过本次执行");
      return null;
    }

    // Redis 不可用时默认仍降级执行（归档幂等，不能因缓存故障停掉保留策略）；
    // 多实例部署可设 LOG_ARCHIVE_REQUIRE_LOCK=true，宁可不归档也不要并发重复扫描。
    if (!lock.owner && getLogEnv().LOG_ARCHIVE_REQUIRE_LOCK === "true") {
      if (options.throwOnBusy) {
        throw new ConflictException({
          code: ERROR_CODES.LOG_CONFLICT,
          message: "日志归档锁不可用，请稍后重试",
        });
      }
      this.logger.warn(
        "Redis 不可用且 LOG_ARCHIVE_REQUIRE_LOCK=true，跳过本次执行",
      );
      return null;
    }

    // 大批量归档可能超过锁 TTL：定期续期，避免锁过期后另一个实例并发归档
    const renewTimer: ReturnType<typeof setInterval> | undefined = lock.owner
      ? setInterval(
          () => void this.renewLock(lock.owner, lockTtlSeconds),
          LogArchiveLockService.renewIntervalMs(lockTtlSeconds),
        )
      : undefined;
    renewTimer?.unref?.();

    return {
      release: async () => {
        if (renewTimer) clearInterval(renewTimer);
        await this.releaseLock(lock.owner);
      },
    };
  }

  /**
   * 获取归档互斥锁
   *
   * @returns 成功时返回持有者标识；被其他实例持有时返回 null；
   *          Redis 不可用时返回空 owner（降级为不加锁执行）。
   */
  private async acquireLock(
    ttlSeconds: number = LogArchiveLockService.LOCK_TTL_SECONDS,
  ): Promise<{ owner: string } | null> {
    const owner = randomUUID();
    try {
      const result = await this.redis
        .getClient()
        .set(
          LogArchiveLockService.LOCK_KEY,
          owner,
          "EX",
          ttlSeconds,
          "NX",
        );
      return result === "OK" ? { owner } : null;
    } catch (error) {
      this.logger.warn(
        `归档锁获取失败，降级为不加锁执行: ${(error as Error).message}`,
      );
      return { owner: "" };
    }
  }

  /** 释放归档锁（仅当仍由本实例持有时删除，避免误删他人锁） */
  private async releaseLock(owner: string): Promise<void> {
    if (!owner) return;
    try {
      await this.redis.getClient().eval(
        `if redis.call('GET', KEYS[1]) == ARGV[1] then
           return redis.call('DEL', KEYS[1])
         else
           return 0
         end`,
        1,
        LogArchiveLockService.LOCK_KEY,
        owner,
      );
    } catch {
      // 锁会在 TTL 后自动释放
    }
  }

  /**
   * 续期归档锁（仅当仍由本实例持有时）
   *
   * 大批量归档耗时可能超过锁 TTL；不续期会让锁提前过期，
   * 另一个实例就可能同时归档。续期失败只记录日志，不中断归档。
   */
  private async renewLock(owner: string, ttlSeconds: number): Promise<void> {
    if (!owner) return;
    try {
      const renewed = await this.redis.getClient().eval(
        `if redis.call('GET', KEYS[1]) == ARGV[1] then
           return redis.call('EXPIRE', KEYS[1], ARGV[2])
         else
           return 0
         end`,
        1,
        LogArchiveLockService.LOCK_KEY,
        owner,
        ttlSeconds,
      );
      if (Number(renewed) === 0) {
        this.logger.warn("归档锁已丢失（可能已过期），本实例仍在归档");
      }
    } catch (error) {
      this.logger.warn(`归档锁续期失败: ${(error as Error).message}`);
    }
  }
}

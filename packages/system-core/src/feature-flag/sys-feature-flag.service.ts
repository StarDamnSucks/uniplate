/**
 * @file 功能开关服务
 *
 * 提供运行时功能开关（feature flag）的管理 CRUD 与评估：
 * - 管理端分页列表 / 创建 / 更新 / 删除（写入后立即失效缓存）；
 * - 评估接口按当前用户返回全部开关结果；
 * - 后端业务用 {@link isEnabled} 读取开关，未配置/关闭时返回 false 走旧路径。
 *
 * 缓存策略：`CacheHelper.getOrSetVersioned` 缓存全部开关快照（5 分钟），
 * 写操作成功后递增版本号并删除缓存 key；Redis 故障时缓存自动降级为直接查库。
 */

import { ConflictException, Injectable, Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  CacheHelper,
  PrismaService,
  RedisService,
  buildOrderBy,
  findOrThrow,
  handlePrismaError,
  paginatedQuery,
  type DtoConforms,
  type Expect,
  type PaginatedResult,
} from "@uniplate/server-core";
import { CACHE_TTL, REDIS_KEYS } from "@uniplate/server-core";
import { CACHE_VERSION_TTL } from "@uniplate/contracts/server";
import { ERROR_CODES } from "@uniplate/contracts";
import type { CurrentUser } from "@uniplate/server-core";
import {
  evaluateFeatureFlag,
  type FeatureFlagContext,
  type FeatureFlagSnapshot,
} from "./feature-flag-evaluator";
import { CreateFeatureFlagDto } from "./dto/create-feature-flag.dto";
import { UpdateFeatureFlagDto } from "./dto/update-feature-flag.dto";
import { ListFeatureFlagDto } from "./dto/list-feature-flag.dto";
import type { FeatureFlagResponseDto } from "./dto/feature-flag-response.dto";
import {
  FEATURE_FLAG_SORT_WHITELIST,
  buildFeatureFlagFilters,
} from "./dto/feature-flag-filter";

/** 功能开关响应字段 */
const FEATURE_FLAG_SELECT = {
  flagId: true,
  flagKey: true,
  description: true,
  enabled: true,
  rolloutPercent: true,
  targetUserIds: true,
  targetRoleIds: true,
  createTime: true,
  updateTime: true,
} satisfies Prisma.SysFeatureFlagSelect;

/** 功能开关列表项（Prisma 行） */
type FeatureFlagListItem = Prisma.SysFeatureFlagGetPayload<{
  select: typeof FEATURE_FLAG_SELECT;
}>;

/** 编译期断言：FEATURE_FLAG_SELECT 序列化后的字段与类型必须与 FeatureFlagResponseDto 一致 */
type _FeatureFlagSelectMatchesDto = Expect<
  DtoConforms<FeatureFlagListItem, FeatureFlagResponseDto>
>;

/** 评估所需的用户最小信息 */
export type FeatureFlagUser = Pick<CurrentUser, "id" | "roleIds">;

/** 运行时功能开关服务 */
@Injectable()
export class SysFeatureFlagService {
  private readonly logger = new Logger(SysFeatureFlagService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: CacheHelper,
    private readonly redis: RedisService,
  ) {}

  /**
   * 查询功能开关列表（分页）
   *
   * @param query - 分页与 flagKey 模糊搜索条件
   */
  async list(
    query?: ListFeatureFlagDto,
  ): Promise<PaginatedResult<FeatureFlagListItem>> {
    return paginatedQuery(
      (args: Prisma.SysFeatureFlagFindManyArgs) =>
        this.prisma.sysFeatureFlag.findMany({
          ...args,
          select: FEATURE_FLAG_SELECT,
        }),
      (args: Prisma.SysFeatureFlagCountArgs) =>
        this.prisma.sysFeatureFlag.count(args),
      { ...buildFeatureFlagFilters(query ?? {}) },
      query,
      buildOrderBy(
        query,
        FEATURE_FLAG_SORT_WHITELIST,
        [{ flagId: "asc" }],
        "flagId",
      ) as Prisma.SysFeatureFlagOrderByWithRelationInput[],
    );
  }

  /**
   * 创建功能开关
   *
   * 未传的字段使用默认值：enabled=false（默认关闭）、rolloutPercent=0、
   * 白名单为空数组。
   *
   * @param data - 开关配置
   */
  async create(data: CreateFeatureFlagDto): Promise<FeatureFlagListItem> {
    const existing = await this.prisma.sysFeatureFlag.findUnique({
      where: { flagKey: data.flagKey },
      select: { flagId: true },
    });
    if (existing) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT,
        message: "功能开关标识已存在",
      });
    }

    try {
      const created = await this.prisma.sysFeatureFlag.create({
        data: {
          flagKey: data.flagKey,
          description: data.description ?? "",
          enabled: data.enabled ?? false,
          rolloutPercent: data.rolloutPercent ?? 0,
          targetUserIds: normalizeIds(data.targetUserIds),
          targetRoleIds: normalizeIds(data.targetRoleIds),
        },
        select: FEATURE_FLAG_SELECT,
      });
      await this.invalidateCache();
      return created;
    } catch (error: unknown) {
      handlePrismaError(error, { uniqueMessage: "功能开关标识已存在" });
    }
  }

  /**
   * 更新功能开关
   *
   * flagKey 创建后不可修改（update DTO 不包含该字段）；未传的字段保持原值。
   *
   * @param flagId - 开关 ID
   * @param data - 需要更新的字段
   */
  async update(
    flagId: bigint,
    data: UpdateFeatureFlagDto,
  ): Promise<FeatureFlagListItem> {
    await findOrThrow(
      (args: Prisma.SysFeatureFlagFindUniqueArgs) =>
        this.prisma.sysFeatureFlag.findUnique(args),
      { flagId },
      "功能开关",
    );

    try {
      const updated = await this.prisma.sysFeatureFlag.update({
        where: { flagId },
        data: {
          ...(data.description !== undefined
            ? { description: data.description }
            : {}),
          ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
          ...(data.rolloutPercent !== undefined
            ? { rolloutPercent: data.rolloutPercent }
            : {}),
          ...(data.targetUserIds !== undefined
            ? { targetUserIds: normalizeIds(data.targetUserIds) }
            : {}),
          ...(data.targetRoleIds !== undefined
            ? { targetRoleIds: normalizeIds(data.targetRoleIds) }
            : {}),
        },
        select: FEATURE_FLAG_SELECT,
      });
      await this.invalidateCache();
      return updated;
    } catch (error: unknown) {
      handlePrismaError(error);
    }
  }

  /**
   * 删除功能开关（物理删除，配置表可重建）
   *
   * 删除后所有用户对该开关的评估都回到默认关闭（走旧路径）。
   *
   * @param flagId - 开关 ID
   */
  async remove(flagId: bigint): Promise<{ success: boolean }> {
    await findOrThrow(
      (args: Prisma.SysFeatureFlagFindUniqueArgs) =>
        this.prisma.sysFeatureFlag.findUnique(args),
      { flagId },
      "功能开关",
    );
    await this.prisma.sysFeatureFlag.delete({ where: { flagId } });
    await this.invalidateCache();
    return { success: true };
  }

  /**
   * 按当前用户评估全部已配置的功能开关
   *
   * 返回 `{ [flagKey]: boolean }`；未配置的 key 不在结果中，调用方按 false
   * （旧路径）处理。
   *
   * @param currentUser - 当前登录用户
   */
  async evaluateForUser(
    currentUser: FeatureFlagUser,
  ): Promise<Record<string, boolean>> {
    const flags = await this.loadSnapshot();
    const context: FeatureFlagContext = {
      userId: currentUser.id,
      roleIds: currentUser.roleIds,
    };
    const result: Record<string, boolean> = {};
    for (const [flagKey, flag] of Object.entries(flags)) {
      result[flagKey] = evaluateFeatureFlag(flag, context);
    }
    return result;
  }

  /**
   * 判断某个功能开关对当前用户是否开启（供后端业务代码使用）
   *
   * 开关未配置、总开关关闭或评估不命中时返回 false，调用方据此走旧路径。
   *
   * @param flagKey - 开关标识
   * @param currentUser - 当前登录用户
   */
  async isEnabled(
    flagKey: string,
    currentUser: FeatureFlagUser,
  ): Promise<boolean> {
    const flags = await this.loadSnapshot();
    return evaluateFeatureFlag(flags[flagKey] ?? null, {
      userId: currentUser.id,
      roleIds: currentUser.roleIds ?? [],
    });
  }

  /**
   * 读取全部开关快照（走版本化缓存，Redis 不可用时直接查库）
   *
   * @returns 以 flagKey 为键的开关快照映射
   */
  private async loadSnapshot(): Promise<Record<string, FeatureFlagSnapshot>> {
    return this.cache.getOrSetVersioned(
      REDIS_KEYS.CACHE_FEATURE_FLAGS,
      REDIS_KEYS.CACHE_FEATURE_FLAGS_VERSION,
      async () => {
        const rows = await this.prisma.sysFeatureFlag.findMany({
          select: FEATURE_FLAG_SELECT,
          orderBy: { flagId: "asc" },
        });
        return Object.fromEntries(
          rows.map((row) => [row.flagKey, toSnapshot(row)]),
        );
      },
      CACHE_TTL.FEATURE_FLAGS,
    );
  }

  /**
   * 写操作成功后失效开关缓存
   *
   * 先递增版本号（旧缓存立即不可达）再删除 key；Redis 故障时吞掉错误，
   * 业务写入不回滚，缓存最迟在 TTL（5 分钟）到期后恢复一致。
   */
  private async invalidateCache(): Promise<void> {
    try {
      await this.redis.incr(
        REDIS_KEYS.CACHE_FEATURE_FLAGS_VERSION,
        CACHE_VERSION_TTL,
      );
      await this.redis.del(REDIS_KEYS.CACHE_FEATURE_FLAGS);
    } catch (error: unknown) {
      this.logger.warn(
        `功能开关缓存失效失败，等待 TTL 到期后自动恢复: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

/** 转换为评估快照（只保留评估需要的字段） */
function toSnapshot(row: FeatureFlagListItem): FeatureFlagSnapshot {
  return {
    flagKey: row.flagKey,
    enabled: row.enabled,
    rolloutPercent: row.rolloutPercent,
    targetUserIds: row.targetUserIds,
    targetRoleIds: row.targetRoleIds,
  };
}

/** 白名单 ID 去重（保持首次出现的顺序） */
function normalizeIds(ids: readonly string[] | undefined): string[] {
  return ids ? Array.from(new Set(ids)) : [];
}

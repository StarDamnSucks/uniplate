/**
 * @file RBAC 缓存失效服务
 *
 * 从 server-core 的 CacheHelper 下沉：菜单/部门/权限/用户状态缓存
 * 属于 RBAC 领域编排，不再放在「通用缓存工具」里。
 */
import { Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import {
  CACHE_VERSION_TTL,
  REDIS_KEYS,
  isCacheLockKey,
} from "@uniplate/contracts/server";
import {
  type RedisBatchCommand,
  PrismaService,
  RedisDegradedLogger,
  RedisService,
  runInJobSpan,
} from "@uniplate/server-core";
import { findRoleMemberIds } from "./queries/role-membership-query";

/** 角色可声明的缓存失效字段 */
export type RoleCacheField = "dataScope" | "status" | "menus" | "depts";

/** 部门可声明的缓存失效字段 */
export type DeptCacheField = "tree" | "name" | "structure";

/** 菜单可声明的缓存失效字段 */
export type MenuCacheField = "tree" | "permissions";

/** 用户可声明的缓存失效字段 */
export type UserCacheField = "status" | "permissions";

/**
 * 一次写操作对应的缓存失效声明
 *
 * 使用可辨识联合：每个实体只接受自己的字段集合，避免
 * `{ entity: "role", fields: ["permissions"] }` 这类静默无效组合。
 */
export type RbacCacheChange =
  | { entity: "role"; id: bigint; fields: readonly RoleCacheField[] }
  | { entity: "dept"; id?: bigint; fields: readonly DeptCacheField[] }
  | { entity: "menu"; id?: bigint; fields: readonly MenuCacheField[] }
  | { entity: "user"; id: bigint; fields: readonly UserCacheField[] }
  | {
      entity: "user";
      ids: Array<bigint | string>;
      fields: readonly UserCacheField[];
    };

/** 角色写操作中会改变用户权限集合的字段 */
const ROLE_PERMISSION_FIELDS: readonly RoleCacheField[] = [
  "dataScope",
  "status",
  "menus",
  "depts",
];

/** RBAC 缓存失效补偿的进程内累计统计（进程重启后清零） */
export interface RbacCacheStats {
  /** 版本号递增失败次数（含恢复重试中的失败） */
  bumpFailures: number;
  /** 恢复后补递增成功的版本号数量 */
  recoveredKeys: number;
  /** 重试耗尽后放弃的版本号数量 */
  abandonedKeys: number;
}

/**
 * 全局共享的 RBAC 缓存失效统计
 *
 * 服务在 system-core 实例化，指标在 admin-api 读取，因此用模块级
 * 对象共享（与 LOGIN_LOG_STATS 同一模式）。
 */
export const RBAC_CACHE_STATS: RbacCacheStats = {
  bumpFailures: 0,
  recoveredKeys: 0,
  abandonedKeys: 0,
};

@Injectable()
export class RbacCacheService implements OnModuleDestroy {
  private readonly logger = new Logger(RbacCacheService.name);
  /** Redis 故障期间的降级日志节流器 */
  private readonly redisLog = new RedisDegradedLogger(this.logger);

  /**
   * Redis 故障期间递增失败的版本号 key
   *
   * 版本号递增是缓存失效的主路径：失败时旧值会存活到各自 TTL
   * （权限 5 分钟、菜单/部门树 10 分钟）。登记后按指数退避重试，
   * Redis 恢复即补递增，旧缓存立即不可达而不必等 TTL 自然过期。
   */
  private readonly pendingVersionBumps = new Set<string>();
  /** 恢复重试定时器 */
  private flushTimer?: ReturnType<typeof setTimeout> | undefined;
  /** 已重试次数（用于指数退避与上限判断） */
  private flushAttempts = 0;
  /** 恢复重试的初始间隔：15 秒 */
  private static readonly FLUSH_RETRY_BASE_MS = 15_000;
  /** 恢复重试间隔上限：60 秒 */
  private static readonly FLUSH_RETRY_MAX_MS = 60_000;
  /** 最大重试次数：约覆盖最长 10 分钟的菜单/部门树 TTL 后停止 */
  private static readonly FLUSH_MAX_ATTEMPTS = 12;
  /** 权限失效补偿涉及的版本号 key */
  private static readonly PERMISSION_VERSION_KEYS = [
    REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
    REDIS_KEYS.PERM_GLOBAL_VERSION,
  ] as const;

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

  /** 应用关闭时取消恢复重试，避免测试/热重载后残留定时器 */
  onModuleDestroy(): void {
    this.cancelVersionFlush();
  }

  /**
   * 表驱动的缓存失效入口
   *
   * 各域只声明「改了哪个实体的哪些字段」，由这里决定失效哪些缓存。
   * 字段语义：
   * - role：dataScope / status / menus / depts（任一命中即清理该角色用户的权限缓存）
   * - dept：tree（部门树/扁平）/ name（树 + 名称键）/ structure（树 + 名称键 + 全部权限）
   * - menu：tree（菜单树/全量）/ permissions（树 + 全部权限）
   * - user：status（状态缓存）/ permissions（权限缓存）；单 id 与批量 ids 分别走单条/批量命令
   */
  async invalidateFor(change: RbacCacheChange): Promise<void> {
    if (change.entity === "role") {
      if (
        !ROLE_PERMISSION_FIELDS.some((field) =>
          change.fields.includes(field),
        )
      ) {
        return;
      }
      try {
        const memberIds = await findRoleMemberIds(this.prisma, change.id);
        await this.clearUserPermissionCaches(memberIds.map(String));
      } catch (error) {
        this.logger.warn(
          `清除角色 ${change.id} 关联用户缓存失败: ${(error as Error).message}`,
        );
        await this.clearAllPermissionCache();
      }
      return;
    }

    if (change.entity === "dept") {
      await this.invalidateDeptCaches();
      const clearsDeptName =
        change.fields.includes("name") || change.fields.includes("structure");
      if (change.id !== undefined && clearsDeptName) {
        await this.safeDel(`${REDIS_KEYS.CACHE_DEPT_NAME}${change.id}`);
      }
      if (change.fields.includes("structure")) {
        await this.clearAllPermissionCache();
      }
      return;
    }

    if (change.entity === "menu") {
      await this.invalidateMenuCaches();
      if (change.fields.includes("permissions")) {
        await this.clearAllPermissionCache();
      }
      return;
    }

    // 单条操作用单条方法：Redis 异常只 warn，不影响已提交的业务请求
    if ("id" in change) {
      const userId = String(change.id);
      if (change.fields.includes("status")) {
        await this.clearUserStatusCache(userId);
      }
      if (change.fields.includes("permissions")) {
        await this.clearUserPermissionCache(userId);
      }
      return;
    }

    const ids = [...new Set(change.ids.map((id) => String(id)))];
    if (ids.length === 0) return;
    const tasks: Array<Promise<void>> = [];
    if (change.fields.includes("status")) {
      tasks.push(this.clearUserStatusCaches(ids));
    }
    if (change.fields.includes("permissions")) {
      tasks.push(this.clearUserPermissionCaches(ids));
    }
    await Promise.all(tasks);
  }

  /** 失效菜单相关缓存：先递增版本号，再删除树/全量缓存 */
  async invalidateMenuCaches(): Promise<void> {
    await this.invalidateVersionedCaches(
      REDIS_KEYS.CACHE_MENUS_VERSION,
      "递增菜单缓存版本失败",
      [REDIS_KEYS.CACHE_MENUS_TREE, REDIS_KEYS.CACHE_MENUS_ALL],
    );
  }

  /** 失效部门相关缓存：先递增版本号，再删除树/扁平缓存 */
  async invalidateDeptCaches(): Promise<void> {
    await this.invalidateVersionedCaches(
      REDIS_KEYS.CACHE_DEPTS_VERSION,
      "递增部门缓存版本失败",
      [REDIS_KEYS.CACHE_DEPTS_TREE, REDIS_KEYS.CACHE_DEPTS_FLAT],
    );
  }

  /**
   * 版本号驱动的缓存失效
   *
   * 版本号递增与 key 删除任一失败都登记补偿：只补递增版本号即可让
   * 旧缓存不可达，不必记住每个具体 key。
   */
  private async invalidateVersionedCaches(
    versionKey: string,
    failureMessage: string,
    cacheKeys: readonly string[],
  ): Promise<void> {
    const bumped = await this.bumpVersion(versionKey, failureMessage);
    const deleted = await Promise.all(cacheKeys.map((key) => this.safeDel(key)));
    if (!bumped || deleted.includes(false)) {
      this.scheduleVersionFlush(versionKey);
    }
  }

  /**
   * 清除所有权限缓存（用户权限 + 数据权限）
   *
   * 版本号是失效主路径；只有版本号递增失败（Redis 故障）时才退回 SCAN。
   */
  async clearAllPermissionCache(): Promise<void> {
    const client = this.redis.getClient();

    if (await this.bumpGlobalPermissionVersions()) {
      this.resolveVersionFlush(RbacCacheService.PERMISSION_VERSION_KEYS);
      return;
    }
    // 版本推进失败说明 Redis 仍不可用：旧权限会存活到 5 分钟 TTL。
    // 记录待恢复标志，Redis 恢复后主动递增版本，缩短这段窗口。
    this.schedulePermissionFlush();

    try {
      for (const pattern of [
        `${REDIS_KEYS.PERM_USER}*`,
        `${REDIS_KEYS.CACHE_DATA_SCOPE}[0-9]*`,
      ]) {
        const stream = client.scanStream({ match: pattern, count: 100 });
        for await (const chunk of stream) {
          if (!Array.isArray(chunk)) continue;
          // 锁 key 也匹配前缀模式，删除会让并发回填失去互斥
          const deletable = chunk.filter(
            (key: unknown): key is string =>
              typeof key === "string" && !isCacheLockKey(key),
          );
          if (deletable.length > 0) await client.del(...deletable);
        }
      }
    } catch (error) {
      this.redisLog.failure("清除全部权限缓存失败", error);
    }
  }

  /**
   * 清除用户状态缓存：先递增版本号，再删除状态缓存
   *
   * 状态缓存 TTL 只有 30 秒，版本递增失败时不做恢复补偿：旧值会在
   * 一个 TTL 内自然过期，且状态变更不涉及权限收紧。
   */
  async clearUserStatusCache(userId: number | string): Promise<void> {
    try {
      await this.redis.incr(
        `${REDIS_KEYS.USER_STATUS_VERSION}${userId}`,
        CACHE_VERSION_TTL,
      );
      this.redisLog.success();
    } catch (err) {
      this.redisLog.failure(`递增用户 ${userId} 状态版本失败`, err);
    }
    try {
      await this.redis.del(`${REDIS_KEYS.USER_STATUS}${userId}`);
      this.redisLog.success();
    } catch (err) {
      this.redisLog.failure(`清除用户 ${userId} 状态缓存失败`, err);
    }
  }

  /** 批量清除用户状态缓存（单次 pipeline） */
  async clearUserStatusCaches(
    userIds: Array<number | string>,
  ): Promise<void> {
    const ids = [...new Set(userIds.map((id) => String(id)))];
    if (ids.length === 0) return;

    const commands: RedisBatchCommand[] = [];
    for (const id of ids) {
      commands.push(
        {
          op: "incr",
          key: `${REDIS_KEYS.USER_STATUS_VERSION}${id}`,
          ttl: CACHE_VERSION_TTL,
        },
        { op: "del", key: `${REDIS_KEYS.USER_STATUS}${id}` },
      );
    }
    try {
      await this.redis.execBatch(commands);
      this.redisLog.success();
    } catch (err) {
      this.redisLog.failure(
        `批量清除 ${ids.length} 个用户的状态缓存失败`,
        err,
      );
      for (const id of ids) await this.clearUserStatusCache(id);
    }
  }

  /** 批量清除用户权限缓存（单次 pipeline） */
  async clearUserPermissionCaches(
    userIds: Array<number | string>,
  ): Promise<void> {
    const ids = [...new Set(userIds.map((id) => String(id)))];
    if (ids.length === 0) return;

    try {
      const commands: RedisBatchCommand[] = [
        {
          op: "incr",
          key: REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
          ttl: CACHE_VERSION_TTL,
        },
      ];
      for (const userId of ids) {
        commands.push(
          {
            op: "incr",
            key: `${REDIS_KEYS.PERM_VERSION}${userId}`,
            ttl: CACHE_VERSION_TTL,
          },
          { op: "del", key: `${REDIS_KEYS.PERM_USER}${userId}` },
          { op: "del", key: `${REDIS_KEYS.CACHE_DATA_SCOPE}${userId}` },
        );
      }
      await this.redis.execBatch(commands);
      this.redisLog.success();
    } catch (err) {
      this.redisLog.failure(
        `批量清除 ${ids.length} 个用户的权限缓存失败`,
        err,
      );
      await this.clearAllPermissionCache();
    }
  }

  /** 清除单个用户权限缓存 */
  async clearUserPermissionCache(userId: number | string): Promise<void> {
    try {
      await this.redis.incr(
        `${REDIS_KEYS.PERM_VERSION}${userId}`,
        CACHE_VERSION_TTL,
      );
      await this.redis.incr(
        REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
        CACHE_VERSION_TTL,
      );
      this.redisLog.success();
    } catch (err) {
      this.redisLog.failure(`递增用户 ${userId} 权限版本失败`, err);
      // 版本没推进成功：恢复后统一递增全局版本兜底
      this.schedulePermissionFlush();
    }

    try {
      await Promise.all([
        this.redis.del(`${REDIS_KEYS.PERM_USER}${userId}`),
        this.redis.del(`${REDIS_KEYS.CACHE_DATA_SCOPE}${userId}`),
      ]);
      this.redisLog.success();
    } catch (err) {
      this.redisLog.failure(`清除用户 ${userId} 权限缓存失败`, err);
    }
  }

  private async bumpVersion(
    key: string,
    failureMessage: string,
  ): Promise<boolean> {
    try {
      await this.redis.incr(key, CACHE_VERSION_TTL);
      this.redisLog.success();
      return true;
    } catch (error) {
      RBAC_CACHE_STATS.bumpFailures += 1;
      this.redisLog.failure(failureMessage, error);
      return false;
    }
  }

  /**
   * 递增两个全局权限版本号
   *
   * 全局版本号是「没有单独失效过」的缓存的兜底：两个版本号都必须
   * 递增成功，权限集与数据范围缓存才都算失效完成。
   *
   * @returns 两个版本号都递增成功时为 true
   */
  private async bumpGlobalPermissionVersions(): Promise<boolean> {
    const dataScopeVersionOk = await this.bumpVersion(
      REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
      "递增全局数据范围版本失败",
    );
    const permissionVersionOk = await this.bumpVersion(
      REDIS_KEYS.PERM_GLOBAL_VERSION,
      "递增全局权限版本失败",
    );
    return dataScopeVersionOk && permissionVersionOk;
  }

  /** 权限失效补偿：Redis 恢复后补递增两个全局权限版本号 */
  private schedulePermissionFlush(): void {
    for (const key of RbacCacheService.PERMISSION_VERSION_KEYS) {
      this.scheduleVersionFlush(key);
    }
  }

  /** 登记一个需要在 Redis 恢复后补递增的版本号 */
  private scheduleVersionFlush(key: string): void {
    this.pendingVersionBumps.add(key);
    this.armFlushTimer();
  }

  /** 安排重试定时器（已有定时器时复用，退避按累计次数计算） */
  private armFlushTimer(): void {
    if (this.flushTimer) return;
    const delay = Math.min(
      RbacCacheService.FLUSH_RETRY_BASE_MS * 2 ** this.flushAttempts,
      RbacCacheService.FLUSH_RETRY_MAX_MS,
    );
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      void this.retryVersionFlush();
    }, delay);
    // 不阻止进程退出
    this.flushTimer.unref?.();
  }

  /** 恢复重试：逐个补递增失败过的版本号，全部成功即停止 */
  private async retryVersionFlush(): Promise<void> {
    if (this.pendingVersionBumps.size === 0) return;

    // 每次恢复重试包成一个后台 job span，便于按 trace 追踪权限缓存失效补偿
    await runInJobSpan(
      { name: "rbac-cache-version-flush", type: "background" },
      async () => {
        this.flushAttempts += 1;

        for (const key of [...this.pendingVersionBumps]) {
          if (await this.bumpVersion(key, `补递增缓存版本失败: ${key}`)) {
            this.pendingVersionBumps.delete(key);
            RBAC_CACHE_STATS.recoveredKeys += 1;
          }
        }

        if (this.pendingVersionBumps.size === 0) {
          this.logger.log("Redis 已恢复，已补做失败的缓存失效");
          this.cancelVersionFlush();
          return;
        }
        if (this.flushAttempts >= RbacCacheService.FLUSH_MAX_ATTEMPTS) {
          // 已覆盖最长缓存 TTL，旧值自然过期，停止重试
          RBAC_CACHE_STATS.abandonedKeys += this.pendingVersionBumps.size;
          this.logger.warn(
            `${this.pendingVersionBumps.size} 个缓存版本号补递增重试耗尽，旧缓存将自然过期`,
          );
          this.cancelVersionFlush();
          return;
        }
        this.armFlushTimer();
      },
    );
  }

  /** 移除已完成的版本号；集合为空时取消重试 */
  private resolveVersionFlush(keys: readonly string[]): void {
    for (const key of keys) this.pendingVersionBumps.delete(key);
    if (this.pendingVersionBumps.size === 0) this.cancelVersionFlush();
  }

  /** 取消全部待补失效与重试定时器 */
  private cancelVersionFlush(): void {
    this.pendingVersionBumps.clear();
    this.flushAttempts = 0;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  private async safeDel(key: string): Promise<boolean> {
    try {
      await this.redis.del(key);
      this.redisLog.success();
      return true;
    } catch (err) {
      this.redisLog.failure(`Redis 删除失败: ${key}`, err);
      return false;
    }
  }
}

/**
 * @file RBAC 缓存失效服务
 *
 * 从 server-core 的 CacheHelper 下沉：菜单/部门/权限/用户状态缓存
 * 属于 RBAC 领域编排，不再放在「通用缓存工具」里。
 */
import { Injectable, Logger } from "@nestjs/common";
import { CACHE_VERSION_TTL, REDIS_KEYS } from "@uniplate/contracts";
import {
  type RedisBatchCommand,
  PrismaService,
  RedisService,
} from "@uniplate/server-core";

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

@Injectable()
export class RbacCacheService {
  private readonly logger = new Logger(RbacCacheService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
  ) {}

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
        const userRoles = await this.prisma.sysUserRole.findMany({
          where: { roleId: change.id },
          select: { userId: true },
        });
        await this.clearUserPermissionCaches(
          userRoles.map((item) => String(item.userId)),
        );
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
    try {
      await this.redis.incr(REDIS_KEYS.CACHE_MENUS_VERSION, CACHE_VERSION_TTL);
    } catch (err) {
      this.logger.warn("递增菜单缓存版本失败", (err as Error).message);
    }
    await Promise.all([
      this.safeDel(REDIS_KEYS.CACHE_MENUS_TREE),
      this.safeDel(REDIS_KEYS.CACHE_MENUS_ALL),
    ]);
  }

  /** 失效部门相关缓存：先递增版本号，再删除树/扁平缓存 */
  async invalidateDeptCaches(): Promise<void> {
    try {
      await this.redis.incr(REDIS_KEYS.CACHE_DEPTS_VERSION, CACHE_VERSION_TTL);
    } catch (err) {
      this.logger.warn("递增部门缓存版本失败", (err as Error).message);
    }
    await Promise.all([
      this.safeDel(REDIS_KEYS.CACHE_DEPTS_TREE),
      this.safeDel(REDIS_KEYS.CACHE_DEPTS_FLAT),
    ]);
  }

  /**
   * 清除所有权限缓存（用户权限 + 数据权限）
   *
   * 版本号是失效主路径；只有版本号递增失败（Redis 故障）时才退回 SCAN。
   */
  async clearAllPermissionCache(): Promise<void> {
    const client = this.redis.getClient();

    const dataScopeVersionOk = await this.bumpVersion(
      REDIS_KEYS.CACHE_DATA_SCOPE_VERSION,
      "递增全局数据范围版本失败",
    );
    const permissionVersionOk = await this.bumpVersion(
      REDIS_KEYS.PERM_GLOBAL_VERSION,
      "递增全局权限版本失败",
    );

    if (dataScopeVersionOk && permissionVersionOk) return;

    try {
      for (const pattern of [
        `${REDIS_KEYS.PERM_USER}*`,
        `${REDIS_KEYS.CACHE_DATA_SCOPE}[0-9]*`,
      ]) {
        const stream = client.scanStream({ match: pattern, count: 100 });
        for await (const keys of stream) {
          if (keys.length > 0) await client.del(...keys);
        }
      }
    } catch (error) {
      this.logger.warn("清除全部权限缓存失败", (error as Error).message);
    }
  }

  /** 清除用户状态缓存：先递增版本号，再删除状态缓存 */
  async clearUserStatusCache(userId: number | string): Promise<void> {
    try {
      await this.redis.incr(
        `${REDIS_KEYS.USER_STATUS_VERSION}${userId}`,
        CACHE_VERSION_TTL,
      );
    } catch (err) {
      this.logger.warn(
        `递增用户 ${userId} 状态版本失败: ${(err as Error).message}`,
      );
    }
    try {
      await this.redis.del(`${REDIS_KEYS.USER_STATUS}${userId}`);
    } catch (err) {
      this.logger.warn(
        `清除用户 ${userId} 状态缓存失败: ${(err as Error).message}`,
      );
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
    } catch (err) {
      this.logger.warn(
        `批量清除 ${ids.length} 个用户的状态缓存失败: ${(err as Error).message}`,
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
    } catch (err) {
      this.logger.warn(
        `批量清除 ${ids.length} 个用户的权限缓存失败: ${(err as Error).message}`,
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
    } catch (err) {
      this.logger.warn(
        `递增用户 ${userId} 权限版本失败: ${(err as Error).message}`,
      );
    }

    try {
      await Promise.all([
        this.redis.del(`${REDIS_KEYS.PERM_USER}${userId}`),
        this.redis.del(`${REDIS_KEYS.CACHE_DATA_SCOPE}${userId}`),
      ]);
    } catch (err) {
      this.logger.warn(
        `清除用户 ${userId} 权限缓存失败: ${(err as Error).message}`,
      );
    }
  }

  private async bumpVersion(
    key: string,
    failureMessage: string,
  ): Promise<boolean> {
    try {
      await this.redis.incr(key, CACHE_VERSION_TTL);
      return true;
    } catch (error) {
      this.logger.warn(failureMessage, (error as Error).message);
      return false;
    }
  }

  private async safeDel(key: string): Promise<void> {
    try {
      await this.redis.del(key);
    } catch (err) {
      this.logger.warn(`Redis 删除失败: ${key}`, (err as Error).message);
    }
  }
}

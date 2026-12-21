/**
 * @file 权限守卫
 *
 * 全局守卫，拦截所有请求并校验当前用户是否拥有所需权限。
 * 读取 @RequirePermissions() 装饰器设置的元数据，与用户权限列表进行比对。
 *
 * 校验逻辑：
 * - 未设置权限要求的接口直接放行
 * - 管理员用户（isAdmin=true）跳过权限校验
 * - 普通用户从 Redis 缓存或数据库查询角色关联的菜单权限进行比对
 * - 用户权限列表使用 Redis Set 缓存（TTL 5 分钟），避免每次请求都查库
 */

import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
  Inject,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ERROR_CODES } from "@uniplate/contracts";
import { PERMISSIONS_KEY } from "./require-permissions.decorator";
import { ANY_PERMISSIONS_KEY } from "./require-any-permissions.decorator";
import { PrismaService } from "@uniplate/server-core";
import { RedisService } from "@uniplate/server-core";
import type { CurrentUser } from "@uniplate/server-core";
import {
  REDIS_KEYS,
  CACHE_TTL,
  withTtlJitter,
} from "@uniplate/server-core";
import { findUserPermissions } from "./queries/permission-query";

/**
 * 权限缓存快照读取脚本
 *
 * 一次往返读取用户版本、全局版本与权限集合，并在 Redis 内完成版本标记校验。
 * KEYS[1] 权限集合 key，KEYS[2] 用户权限版本 key，KEYS[3] 全局权限版本 key。
 * 返回 [version, globalVersion, hit(0/1), members]；未命中或版本不一致时
 * members 为空数组，避免把已经失效的成员传回应用层。
 */
export const READ_PERMISSION_SNAPSHOT_LUA = `
local version = redis.call('GET', KEYS[2]) or '0'
local globalVersion = redis.call('GET', KEYS[3]) or '0'
local members = redis.call('SMEMBERS', KEYS[1])
if #members == 0 then
  return {version, globalVersion, 0, {}}
end
local hasVersion = false
local hasGlobalVersion = false
for _, member in ipairs(members) do
  if member == '__VER__' .. version then
    hasVersion = true
  end
  if member == '__GVER__' .. globalVersion then
    hasGlobalVersion = true
  end
end
if hasVersion and hasGlobalVersion then
  return {version, globalVersion, 1, members}
end
return {version, globalVersion, 0, {}}
`;

/**
 * 权限缓存回写脚本
 *
 * 校验用户版本与全局版本后才 DEL + SADD + EXPIRE，避免查库期间被撤销的
 * 权限在失效后重新写回。KEYS[1] 权限集合，KEYS[2] 用户版本，KEYS[3] 全局版本；
 * ARGV[1] 用户版本，ARGV[2] 全局版本，ARGV[3] TTL（秒），ARGV[4..] 权限成员。
 */
export const WRITE_PERMISSION_SNAPSHOT_LUA = `
local curGlobal = redis.call('GET', KEYS[3])
if (curGlobal or '0') ~= ARGV[2] then return 0 end
local current = redis.call('GET', KEYS[2])
if (current or '0') ~= ARGV[1] then return 0 end
redis.call('DEL', KEYS[1])
for i = 4, #ARGV do redis.call('SADD', KEYS[1], ARGV[i]) end
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
return 1
`;

/** 权限守卫只需当前用户的主键与管理员标记 */
interface PermissionRequest {
  user?: Pick<CurrentUser, "id" | "isAdmin">;
}

/**
 * 权限守卫
 *
 * 实现 NestJS CanActivate 接口，用于全局或路由级别的权限校验。
 * 通过 Reflector 读取路由处理器上的权限元数据，验证当前用户是否满足权限要求。
 */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private reflector: Reflector,
    private prisma: PrismaService,
    private redis: RedisService,
  ) {}

  /**
   * 校验当前请求是否具有访问权限
   *
   * @param context - 执行上下文，包含请求信息和路由元数据
   * @returns true 允许访问；权限不足时抛出 403 ForbiddenException
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    // 从路由处理器和控制器类上获取所需的权限标识
    const requiredPermissions =
      this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const requiredAnyPermissions =
      this.reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    // 未设置权限要求的接口直接放行
    if (
      requiredPermissions.length === 0 &&
      requiredAnyPermissions.length === 0
    ) {
      return true;
    }

    // 获取当前请求中的用户信息（由 JWT 策略注入）
    const { user } = context.switchToHttp().getRequest<PermissionRequest>();
    if (!user) {
      // 有权限要求但无用户信息，说明认证未通过，返回 401 而非 403
      throw new UnauthorizedException({ code: ERROR_CODES.UNAUTHORIZED, message: "未认证的请求" });
    }

    // 管理员用户跳过权限校验，直接放行
    if (user.isAdmin) {
      return true;
    }

    // 从缓存或数据库获取用户权限
    const userPermissions = await this.getUserPermissions(user.id);

    // AND 语义：必须拥有全部 RequirePermissions 声明的权限
    if (!requiredPermissions.every((perm) => userPermissions.has(perm))) {
      throw new ForbiddenException({
        code: ERROR_CODES.RBAC_FORBIDDEN,
        message: "权限不足，无法访问该资源",
      });
    }
    // anyOf 语义：命中任意一个 RequireAnyPermissions 声明的权限即可
    if (
      requiredAnyPermissions.length > 0 &&
      !requiredAnyPermissions.some((perm) => userPermissions.has(perm))
    ) {
      throw new ForbiddenException({
        code: ERROR_CODES.RBAC_FORBIDDEN,
        message: "权限不足，无法访问该资源",
      });
    }
    return true;
  }

  /**
   * 获取用户权限集合（Redis 缓存）
   *
   * 优先从 Redis Set 读取，缓存未命中时查询数据库并写入缓存。
   * 使用 Redis Set 存储权限列表，天然支持去重和批量读取。
   * Redis 读写失败时自动降级到数据库查询，不影响主业务。
   *
   * @param userId - 用户ID
   * @returns 用户拥有的权限标识集合
   */
  private async getUserPermissions(userId: string): Promise<Set<string>> {
    const key = `${REDIS_KEYS.PERM_USER}${userId}`;
    const versionKey = `${REDIS_KEYS.PERM_VERSION}${userId}`;
    const globalVersionKey = REDIS_KEYS.PERM_GLOBAL_VERSION;
    let version: string | null = null;
    let globalVersion: string | null = null;

    try {
      // 版本号用于识别“查库期间权限已被撤销”的并发窗口。
      // 全局版本号由 clearAllPermissionCache 递增，保证「从未单独失效过」
      // 的用户也不会把旧权限集回写（此前只 SCAN 已存在的 perm:ver:*）。
      // 版本读取与 SMEMBERS（含版本校验）合并为一次 Lua 往返。
      const [snapshotVersion, snapshotGlobalVersion, hit, members] =
        await this.redis.evalLua<[string, string, number, string[]]>(
          READ_PERMISSION_SNAPSHOT_LUA,
          [key, versionKey, globalVersionKey],
        );
      version = snapshotVersion ?? "0";
      globalVersion = snapshotGlobalVersion ?? "0";
      if (Number(hit) === 1) {
        // 检查空值标记（防止缓存穿透）
        if (members.includes("__NO_PERM__")) return new Set<string>();
        return new Set(
          members.filter(
            (p) => !p.startsWith("__VER__") && !p.startsWith("__GVER__"),
          ),
        );
      }
      // 旧格式缓存（无版本标记）或版本已变化：视为未命中
    } catch {
      // Redis 读取失败，降级到数据库查询，且跳过回写
      version = null;
      globalVersion = null;
    }

    // 缓存未命中，查询数据库：权限 SQL 只有 rbac/queries 一份实现，
    // 守卫与角色授权校验共用同一过滤口径。
    const permissions = await findUserPermissions(
      this.prisma,
      BigInt(userId),
    );

    // 写入 Redis 缓存：Lua 内校验版本号，SADD 与 EXPIRE 原子完成。
    // 若查库期间权限已被撤销（版本变化），放弃回写，避免旧权限再存活 5 分钟。
    if (version === null || globalVersion === null) {
      return permissions;
    }
    try {
      const members =
        permissions.size > 0
          ? [
              ...permissions,
              `__VER__${version}`,
              `__GVER__${globalVersion}`,
            ]
          : [
              "__NO_PERM__",
              `__VER__${version}`,
              `__GVER__${globalVersion}`,
            ];
      await this.redis.evalLua(
        WRITE_PERMISSION_SNAPSHOT_LUA,
        [key, versionKey, globalVersionKey],
        [
          version,
          globalVersion,
          String(withTtlJitter(CACHE_TTL.PERMISSIONS)),
          ...members,
        ],
      );
    } catch {
      // Redis 写入失败不影响主业务
    }

    return permissions;
  }
}

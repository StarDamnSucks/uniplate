/**
 * @file Redis key 契约
 *
 * 仅经 `@uniplate/contracts/server` 导出，禁止进入前端依赖图。
 * `seed.ts` 与 `server-core` 都从这里取 key，避免 seed 手抄字符串
 * 导致失效遗漏。
 */
export const REDIS_KEYS = {
  /** Token 黑名单: auth:blacklist:{tokenHash} */
  AUTH_BLACKLIST: "auth:blacklist:",
  /** Refresh Token 轮换 jti: auth:rt:{userId} */
  AUTH_REFRESH_JTI: "auth:rt:",
  /** Refresh Token family: auth:rt:fam:{userId} */
  AUTH_REFRESH_FAMILY: "auth:rt:fam:",
  /** 创建类接口幂等记录: idem:{scopeHash}:{keyHash} */
  IDEMPOTENCY: "idem:",
  /** 登录失败计数（用户名 + IP）: auth:fail:{username}:{ip} */
  AUTH_FAIL: "auth:fail:",
  /** 账号维度登录失败计数: auth:fail:account:{username} */
  AUTH_FAIL_ACCOUNT: "auth:fail:account:",
  /** 用户权限: perm:user:{userId} */
  PERM_USER: "perm:user:",
  /** 用户权限版本号: perm:ver:{userId} */
  PERM_VERSION: "perm:ver:",
  /** 全局权限版本号: perm:ver:global */
  PERM_GLOBAL_VERSION: "perm:ver:global",
  /** 菜单树缓存 */
  CACHE_MENUS_TREE: "cache:menus:tree",
  /** 菜单树缓存版本号 */
  CACHE_MENUS_VERSION: "cache:menus:ver",
  /** 管理用全量菜单树缓存 */
  CACHE_MENUS_ALL: "cache:menus:all",
  /** 部门树缓存 */
  CACHE_DEPTS_TREE: "cache:depts:tree",
  /** 部门扁平列表缓存 */
  CACHE_DEPTS_FLAT: "cache:depts:flat",
  /** 部门缓存版本号 */
  CACHE_DEPTS_VERSION: "cache:depts:ver",
  /** 功能开关全量缓存: cache:feature-flags */
  CACHE_FEATURE_FLAGS: "cache:feature-flags",
  /** 功能开关缓存版本号: cache:feature-flags:ver */
  CACHE_FEATURE_FLAGS_VERSION: "cache:feature-flags:ver",
  /** 用户数据权限: cache:datascope:{userId} */
  CACHE_DATA_SCOPE: "cache:datascope:",
  /** 数据范围缓存全局版本号 */
  CACHE_DATA_SCOPE_VERSION: "cache:datascope:ver",
  /** 用户状态: cache:user:status:{userId} */
  USER_STATUS: "cache:user:status:",
  /** 用户状态版本号 */
  USER_STATUS_VERSION: "cache:user:status:ver:",
  /** 部门名称: cache:dept:name:{deptId} */
  CACHE_DEPT_NAME: "cache:dept:name:",
  /** 日志清理任务状态: log:cleanup:task:{taskId} */
  LOG_CLEANUP_TASK: "log:cleanup:task:",
  /** 日志保留调度状态（JSON）：最近成功/失败的窗口与时间 */
  LOG_RETENTION_STATE: "log:retention:state",
  /** 日志保留按调度窗口的执行权: log:retention:claim:{windowKey} */
  LOG_RETENTION_CLAIM: "log:retention:claim:",
  /** 归档冲突指标: metrics:log:archive:conflict */
  METRICS_LOG_ARCHIVE_CONFLICT: "metrics:log:archive:conflict",
  /**
   * 限流 key 前缀: throttle:{tracker}:{throttlerName}:hits|blocked
   *
   * `@nest-lab/throttler-storage-redis` 默认直接以客户端 IP 作 tracker，
   * 多项目共用 Redis 时无法与业务 key 区分；由 admin-api 的限流存储统一
   * 加上该前缀。
   */
  THROTTLE: "throttle:",
} as const;

/** 缓存版本号 key 的 TTL（秒），必须长于所有业务缓存 TTL */
export const CACHE_VERSION_TTL = 3600;

/** 分布式锁 key 的后缀（`{cacheKey}:lock`） */
export const CACHE_LOCK_SUFFIX = ":lock";

/**
 * 判断是否为分布式锁 key
 *
 * SCAN 按前缀清理缓存时，`perm:user:*` 之类的模式同样会匹配到
 * `perm:user:1:lock`：删掉他人持有的锁会让并发回填失去互斥。
 * 所有按模式清理缓存的调用方都必须先跳过锁 key。
 */
export function isCacheLockKey(key: string): boolean {
  return key.endsWith(CACHE_LOCK_SUFFIX);
}

/** seed 清理缓存时使用的 SCAN 模式（与 REDIS_KEYS 同源） */
export const REDIS_KEY_PATTERNS = {
  PERM_VERSION: `${REDIS_KEYS.PERM_VERSION}*`,
  USER_STATUS_VERSION: `${REDIS_KEYS.USER_STATUS_VERSION}*`,
  PERM_USER: `${REDIS_KEYS.PERM_USER}*`,
  DATA_SCOPE: `${REDIS_KEYS.CACHE_DATA_SCOPE}[0-9]*`,
  DEPTS_FLAT: REDIS_KEYS.CACHE_DEPTS_FLAT,
  DEPT_NAME: `${REDIS_KEYS.CACHE_DEPT_NAME}*`,
  USER_STATUS: `${REDIS_KEYS.USER_STATUS}[0-9]*`,
} as const;

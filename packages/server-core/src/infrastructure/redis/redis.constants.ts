/**
 * @file Redis 常量定义
 *
 * key 契约已下沉到 `@uniplate/contracts`，这里只保留缓存 TTL 并向后兼容
 * re-export，避免业务层 import 路径变化。
 */
export { REDIS_KEYS } from "@uniplate/contracts";

/** 默认缓存 TTL（秒） */
export const CACHE_TTL = {
  /** 权限缓存：5 分钟 */
  PERMISSIONS: 300,
  /** Token 黑名单：由 Token 过期时间决定，最大 15 分钟 */
  TOKEN_BLACKLIST: 900,
  /** 菜单树：10 分钟 */
  MENUS_TREE: 600,
  /** 部门树：10 分钟 */
  DEPTS_TREE: 600,
  /** 用户状态：30 秒（状态变更会主动失效） */
  USER_STATUS: 30,
  /** 部门名称：5 分钟（部门改名/删除会主动失效） */
  DEPT_NAME: 300,
} as const;

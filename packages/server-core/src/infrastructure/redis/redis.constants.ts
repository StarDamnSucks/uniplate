/**
 * @file Redis 常量定义
 *
 * key 契约已下沉到 `@uniplate/contracts/server`，这里只保留缓存 TTL
 * 并向后兼容 re-export，避免业务层 import 路径变化。
 */
export { REDIS_KEYS } from "@uniplate/contracts/server";

/** 默认缓存 TTL（秒） */
export const CACHE_TTL = {
  /** 权限缓存：5 分钟 */
  PERMISSIONS: 300,
  /** Token 黑名单兜底：无法解析 Token 过期时间时使用，15 分钟 */
  TOKEN_BLACKLIST: 900,
  /** 菜单树：10 分钟 */
  MENUS_TREE: 600,
  /** 部门树：10 分钟 */
  DEPTS_TREE: 600,
  /** 用户状态：30 秒（状态变更会主动失效） */
  USER_STATUS: 30,
  /** 部门名称：5 分钟（部门改名/删除会主动失效） */
  DEPT_NAME: 300,
  /** 功能开关：5 分钟（管理端写入会主动失效） */
  FEATURE_FLAGS: 300,
} as const;

/** 缓存 TTL 的随机抖动比例（±10%） */
export const CACHE_TTL_JITTER_RATIO = 0.1;

/**
 * 给缓存 TTL 加随机抖动
 *
 * 大量 key 在同一时刻写入（服务重启、批量失效后回填）会同时过期，
 * 造成缓存雪崩式的数据库尖峰。±10% 的抖动足以打散过期时间，
 * 且下限仍远小于版本号 key 的 TTL（CACHE_VERSION_TTL）。
 *
 * 只用于「过期早了只是多查一次库」的缓存：Token 黑名单等
 * 安全语义依赖精确 TTL 的 key 不能使用。
 *
 * @param ttl - 基础 TTL（秒）；undefined/非正数原样返回
 * @param random - 0..1 随机源（测试可注入）
 * @returns 抖动后的 TTL（秒），最小为 1
 */
export function withTtlJitter(
  ttl: number | undefined,
  random: () => number = Math.random,
): number | undefined {
  if (ttl === undefined || !Number.isFinite(ttl) || ttl <= 0) return ttl;
  const ratio = (random() * 2 - 1) * CACHE_TTL_JITTER_RATIO;
  return Math.max(1, Math.round(ttl * (1 + ratio)));
}

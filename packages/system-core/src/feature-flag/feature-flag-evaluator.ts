/**
 * @file 功能开关评估器（纯函数）
 *
 * 运行时功能开关（feature flag）的判定规则，不依赖 Nest/Prisma，便于单测与复用：
 * 1. 未配置或总开关关闭 → false（走旧路径，默认关闭）；
 * 2. 用户/角色白名单命中 → true（只受总开关约束）；
 * 3. 百分比灰度：按 `flagKey:userId` 的稳定哈希分桶到 0-99，小于 rolloutPercent 即命中；
 *    同一用户对同一开关的结果稳定，不随请求/实例变化。
 */

/** 评估所需的开关快照 */
export interface FeatureFlagSnapshot {
  /** 开关标识（参与分桶哈希） */
  flagKey: string;
  /** 总开关；关闭时一律走旧路径 */
  enabled: boolean;
  /** 灰度百分比 0-100 */
  rolloutPercent: number;
  /** 用户白名单 ID */
  targetUserIds: readonly string[];
  /** 角色白名单 ID */
  targetRoleIds: readonly string[];
}

/** 评估上下文 */
export interface FeatureFlagContext {
  /** 当前用户 ID；未登录/匿名时为 null（不能参与百分比分桶） */
  userId: string | null;
  /** 当前用户的角色 ID 列表 */
  roleIds: readonly string[];
}

/** FNV-1a 32 位哈希（无符号） */
function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * 计算用户在某开关上的稳定分桶（0-99）
 *
 * 使用 FNV-1a 对 `flagKey:userId` 取模 100：同一输入在任何实例/进程都得到同一桶，
 * 不同开关对同一用户也会得到不同桶，避免一个用户总是落在所有灰度的同一位置。
 *
 * @param flagKey - 开关标识
 * @param userId - 用户 ID
 * @returns 0-99 的桶号
 */
export function featureFlagBucket(flagKey: string, userId: string): number {
  return fnv1a32(`${flagKey}:${userId}`) % 100;
}

/**
 * 评估一个功能开关对给定用户是否开启
 *
 * @param flag - 开关快照；null/undefined 表示未配置（默认关闭）
 * @param context - 用户与角色上下文
 * @returns 是否开启
 */
export function evaluateFeatureFlag(
  flag: FeatureFlagSnapshot | null | undefined,
  context: FeatureFlagContext,
): boolean {
  if (!flag || flag.enabled !== true) return false;

  if (context.userId && flag.targetUserIds.includes(context.userId)) {
    return true;
  }
  if (
    flag.targetRoleIds.length > 0 &&
    context.roleIds.some((roleId) => flag.targetRoleIds.includes(roleId))
  ) {
    return true;
  }

  // 百分比灰度只对已登录用户生效：匿名用户没有稳定标识，分桶无意义
  if (!context.userId) return false;
  if (flag.rolloutPercent <= 0) return false;
  if (flag.rolloutPercent >= 100) return true;
  return featureFlagBucket(flag.flagKey, context.userId) < flag.rolloutPercent;
}

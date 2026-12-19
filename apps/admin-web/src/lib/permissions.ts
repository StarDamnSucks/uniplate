/**
 * @file 权限判断工具
 *
 * 统一 `*:*:*` 超级权限规则，避免各组件自行实现导致规则漂移。
 */

/** 超级管理员权限码 */
export const SUPER_PERMISSION = "*:*:*";

/** 是否为超级管理员 */
export function isSuperAdmin(permissions: readonly string[]): boolean {
  return permissions.includes(SUPER_PERMISSION);
}

/** 是否拥有指定权限码（空权限码视为放行） */
export function hasPermission(
  permissions: readonly string[],
  code?: string,
): boolean {
  if (!code) return true;
  return isSuperAdmin(permissions) || permissions.includes(code);
}

/** 是否命中任意一个权限码（空列表视为不命中） */
export function hasAnyPermission(
  permissions: readonly string[],
  codes?: readonly string[],
): boolean {
  if (!codes?.length) return false;
  return (
    isSuperAdmin(permissions) ||
    codes.some((code) => permissions.includes(code))
  );
}

/**
 * 综合判断权限要求
 *
 * - 未声明任何要求时放行
 * - 声明 permission 时需精确匹配
 * - 声明 anyOf 时命中任意一个即可
 */
export function isAllowed(
  permissions: readonly string[],
  requirement: {
    permission?: string | undefined;
    anyOf?: readonly string[] | undefined;
  },
): boolean {
  const { permission, anyOf } = requirement;
  if (!permission && !anyOf?.length) return true;
  if (permission && hasPermission(permissions, permission)) return true;
  if (anyOf?.length && hasAnyPermission(permissions, anyOf)) return true;
  return false;
}

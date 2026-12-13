import type { CanActivate, Type } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { DevSkipThrottlerGuard, IpAllowlistGuard } from "@uniplate/server-core";

import { JwtAuthGuard } from "./auth/jwt-auth.guard";
import { MustChangePasswordGuard } from "./auth/must-change-password.guard";
import { PermissionsGuard } from "./rbac/permissions.guard";

/**
 * 全局守卫顺序（生产与集成测试共用）
 *
 * 顺序是硬约束：限流 → IP 白名单 → JWT → 强制改密 → 权限。
 */
export const CORE_GUARDS = [
  DevSkipThrottlerGuard,
  IpAllowlistGuard,
  JwtAuthGuard,
  MustChangePasswordGuard,
  PermissionsGuard,
] as const satisfies readonly Type<CanActivate>[];

/** 构建全局守卫 providers；测试可替换 auth/permissions 实现 */
export function buildCoreGuardProviders({
  jwtAuthGuard = JwtAuthGuard,
  permissionsGuard = PermissionsGuard,
}: {
  jwtAuthGuard?: Type<CanActivate>;
  permissionsGuard?: Type<CanActivate>;
} = {}): Array<{
  provide: typeof APP_GUARD;
  useClass: Type<CanActivate>;
}> {
  return CORE_GUARDS.map((guard) => {
    const useClass =
      guard === JwtAuthGuard
        ? jwtAuthGuard
        : guard === PermissionsGuard
          ? permissionsGuard
          : guard;
    return { provide: APP_GUARD, useClass };
  });
}

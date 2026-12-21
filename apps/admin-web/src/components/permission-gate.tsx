/**
 * @file 权限守卫组件
 *
 * - PermissionGate：按权限码决定是否渲染子节点，用于按钮/菜单项的细粒度控制
 * - RequirePermission：页面级守卫，无权限时展示 403 提示
 *
 * 认证状态未挂载 Provider 时（如独立组件测试）按无权限处理，
 * 避免组件在缺少认证上下文时意外暴露操作入口。
 */
import { useContext, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useStore } from "zustand";

import { Button } from "@/components/ui/button";
import { AuthStoreContext } from "@/stores/auth/auth-provider";
import { createAuthStore } from "@/stores/auth/auth-store";
import { isAllowed } from "@/lib/permissions";

/** 无 Provider 时的兜底 store，默认无任何权限 */
const FALLBACK_AUTH_STORE = createAuthStore();

interface PermissionGateProps {
  /** 需要的权限码；为空表示不校验 */
  permission?: string | undefined;
  /** 满足任意一个权限码即可 */
  anyOf?: string[] | undefined;
  /** 无权限时的替代内容 */
  fallback?: ReactNode;
  children: ReactNode;
}

/** 细粒度权限守卫 */
export function PermissionGate({
  permission,
  anyOf,
  fallback = null,
  children,
}: PermissionGateProps) {
  const store = useContext(AuthStoreContext) ?? FALLBACK_AUTH_STORE;

  const allowed = useStore(store, (state) =>
    isAllowed(state.permissions, { permission, anyOf }),
  );

  return <>{allowed ? children : fallback}</>;
}

/** 页面级权限守卫 */
export function RequirePermission({
  permission,
  children,
}: {
  permission: string;
  children: ReactNode;
}) {
  return (
    <PermissionGate
      permission={permission}
      fallback={
        <div className="flex h-[60vh] flex-col items-center justify-center gap-3 text-center">
          <h1 className="text-xl font-semibold">无权访问</h1>
          <p className="text-muted-foreground text-sm">
            当前账号没有访问该页面的权限，请联系管理员。
          </p>
          <Button asChild variant="outline" size="sm">
            <Link to="/dashboard/default">返回首页</Link>
          </Button>
        </div>
      }
    >
      {children}
    </PermissionGate>
  );
}

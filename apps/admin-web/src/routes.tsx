import { lazy, Suspense, useEffect } from "react";
import { Routes, Route, Navigate, useNavigate } from "react-router-dom";
import { DashboardLayout } from "./layouts/dashboard-layout";
import { AuthLayout } from "./layouts/auth-layout";
import { AuthGuard } from "@/components/auth-guard";
import { RequirePermission } from "@/components/permission-gate";
import { PAGE_PERMISSIONS } from "@/config/permissions";
import {
  ErrorBoundary,
  setErrorBoundaryNavigate,
} from "@/components/error-boundary";
import { Spinner } from "@/components/ui/spinner";
import { useAuthStore } from "@/stores/auth/auth-provider";

// ─── 懒加载页面 ─────────────────────────────────────────────

// 认证
const LoginPage = lazy(() => import("./pages/auth/login/page"));
const ChangePasswordPage = lazy(
  () => import("./pages/auth/change-password/page"),
);
const PrivacyPolicyPage = lazy(() => import("./pages/privacy/page"));

// 404
const NotFoundPage = lazy(() => import("./pages/not-found/page"));

// 工作台
const DefaultDashboard = lazy(() => import("./pages/dashboard/default/page"));

// 账户设置
const AccountPage = lazy(() => import("./pages/account/page"));

// 系统管理
const UsersPage = lazy(() => import("./pages/system/users/page"));
const RolesPage = lazy(() => import("./pages/system/roles/page"));
const MenusPage = lazy(() => import("./pages/system/menus/page"));
const DeptsPage = lazy(() => import("./pages/system/depts/page"));
const FeatureFlagsPage = lazy(
  () => import("./pages/system/feature-flags/page"),
);
const OperationLogsPage = lazy(
  () => import("./pages/system/logs/operation/page"),
);
const LoginLogsPage = lazy(() => import("./pages/system/logs/login/page"));

/** 已登录用户不应再进入登录页（单会话策略下会踢掉其他标签页） */
function GuestOnly({ children }: { children: React.ReactNode }) {
  const accessToken = useAuthStore((s) => s.accessToken);
  const user = useAuthStore((s) => s.user);
  // 登录流程先写 accessToken、再拉取 user；只凭 token 重定向会在 setUser
  // 之前卸载登录表单，与后续 navigate 竞争。两者都就绪才视为已登录。
  if (accessToken && user) return <Navigate to="/dashboard/default" replace />;
  return <>{children}</>;
}

/** 懒加载页面：Suspense + fallback loading */
function LazyLoad({ children }: { children: React.ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-60 items-center justify-center">
          <Spinner />
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

/**
 * 路由懒加载元素包装器
 * 消除重复的 <LazyLoad><Page /></LazyLoad> 模式
 */
function lazyElement(
  Page: React.LazyExoticComponent<() => React.ReactNode>,
  permission?: string,
) {
  const element = (
    <LazyLoad>
      <Page />
    </LazyLoad>
  );

  return {
    element: permission ? (
      <RequirePermission permission={permission}>{element}</RequirePermission>
    ) : (
      element
    ),
  };
}

/**
 * 应用路由配置
 * 全局外层由 ErrorBoundary 包裹（在 app.tsx 或外层组件中），
 * 此处仅保留 Suspense 处理懒加载 loading 状态。
 */
export function AppRoutes() {
  const navigate = useNavigate();

  // 注册 ErrorBoundary 的导航回调（class 组件无法直接使用 hooks）
  useEffect(() => {
    setErrorBoundaryNavigate((path: string) => {
      void navigate(path);
    });
  }, [navigate]);

  return (
    <ErrorBoundary>
      <Routes>
        {/* 公开页面：隐私政策（无需登录，登录页与页脚均可进入） */}
        <Route path="/privacy" {...lazyElement(PrivacyPolicyPage)} />

        {/* 认证路由 - 使用 AuthLayout 布局 */}
        <Route element={<AuthLayout />}>
          <Route
            path="/auth/login"
            element={<GuestOnly>{lazyElement(LoginPage).element}</GuestOnly>}
          />
          <Route
            path="/auth/change-password"
            {...lazyElement(ChangePasswordPage)}
          />
        </Route>

        {/* 受保护路由 */}
        <Route
          path="/"
          element={
            <AuthGuard>
              <DashboardLayout />
            </AuthGuard>
          }
        >
          <Route index element={<Navigate to="/dashboard/default" replace />} />

          {/* 工作台 */}
          <Route path="dashboard">
            <Route index element={<Navigate to="default" replace />} />
            <Route path="default" {...lazyElement(DefaultDashboard)} />
          </Route>

          {/* 账户设置 */}
          <Route path="account" {...lazyElement(AccountPage)} />

          {/* 系统管理 */}
          <Route path="system">
            <Route
              path="users"
              {...lazyElement(UsersPage, PAGE_PERMISSIONS["/system/users"])}
            />
            <Route
              path="roles"
              {...lazyElement(RolesPage, PAGE_PERMISSIONS["/system/roles"])}
            />
            <Route
              path="menus"
              {...lazyElement(MenusPage, PAGE_PERMISSIONS["/system/menus"])}
            />
            <Route
              path="depts"
              {...lazyElement(DeptsPage, PAGE_PERMISSIONS["/system/depts"])}
            />
            <Route
              path="feature-flags"
              {...lazyElement(
                FeatureFlagsPage,
                PAGE_PERMISSIONS["/system/feature-flags"],
              )}
            />
            <Route path="logs">
              <Route
                path="operation"
                {...lazyElement(
                  OperationLogsPage,
                  PAGE_PERMISSIONS["/system/logs/operation"],
                )}
              />
              <Route
                path="login"
                {...lazyElement(
                  LoginLogsPage,
                  PAGE_PERMISSIONS["/system/logs/login"],
                )}
              />
            </Route>
          </Route>

          {/* 404 兜底路由 */}
          <Route path="*" {...lazyElement(NotFoundPage)} />
        </Route>
      </Routes>
    </ErrorBoundary>
  );
}

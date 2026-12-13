import { useEffect } from "react";

import { Outlet, useLocation } from "react-router-dom";

import { ThemeToggle } from "@/components/theme-toggle";
import { ROUTE_META } from "@/navigation/route-meta";

/**
 * 认证页面布局 - 登录表单 + 主题切换
 * 居中登录表单 + 主题切换
 */
export function AuthLayout() {
  const { pathname } = useLocation();

  useEffect(() => {
    document.title = `${ROUTE_META[pathname]?.title ?? "登录"} · Uniplate`;
  }, [pathname]);

  return (
    <main className="bg-background">
      <div className="relative flex h-dvh items-center justify-center p-4">
        {/* 表单区域 */}
        <Outlet />

        {/* 主题切换按钮 */}
        <div className="absolute top-5 left-5">
          <ThemeToggle />
        </div>
      </div>
    </main>
  );
}

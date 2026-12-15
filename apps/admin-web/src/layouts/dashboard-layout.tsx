import { lazy, Suspense } from "react";

import { Link, Outlet, useLocation } from "react-router-dom";

import { Separator } from "@/components/ui/separator";
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/layout/sidebar/app-sidebar";
import { PageBreadcrumb } from "@/components/layout/page-breadcrumb";
import { ThemeToggle } from "@/components/theme-toggle";
import { RouteTitle } from "@/components/layout/route-title";
import { MenusProvider } from "@/hooks/use-menus";
import { ErrorBoundary } from "@/components/error-boundary";
import { APP_CONFIG } from "@/config/app-config";

const SearchDialog = lazy(() =>
  import("@/components/layout/sidebar/search-dialog").then((module) => ({
    default: module.SearchDialog,
  })),
);

/**
 * 仪表板布局 - 包含侧边栏和主内容区
 */
export function DashboardLayout() {
  const location = useLocation();

  return (
    <MenusProvider>
      <RouteTitle />
      <SidebarProvider defaultOpen={true}>
        <AppSidebar />
        <SidebarInset className="min-w-0 overflow-x-clip">
          <header className="sticky top-0 z-50 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 backdrop-blur">
            <div className="flex w-full items-center justify-between px-4 md:px-6">
              <div className="flex items-center gap-1 lg:gap-2">
                <SidebarTrigger className="-ml-1" />
                <Separator
                  orientation="vertical"
                  className="mx-2 data-[orientation=vertical]:h-4 data-[orientation=vertical]:self-center"
                />
                <Suspense
                  fallback={
                    <div
                      aria-hidden="true"
                      className="h-7 w-24 animate-pulse rounded-md bg-muted"
                    />
                  }
                >
                  <SearchDialog />
                </Suspense>
              </div>
              <div className="flex items-center gap-2">
                <ThemeToggle />
              </div>
            </div>
          </header>
          <div className="min-h-0 w-full flex-1 overflow-x-hidden p-4 md:p-6">
            <PageBreadcrumb />
            <ErrorBoundary key={location.pathname} variant="content">
              <Outlet />
            </ErrorBoundary>
          </div>
          <footer className="shrink-0 border-t px-4 py-3 text-center text-xs text-muted-foreground md:px-6">
            <Link
              to="/privacy"
              className="underline-offset-4 hover:text-foreground hover:underline"
            >
              隐私政策
            </Link>
            <span className="mx-2">·</span>
            {APP_CONFIG.copyright}
          </footer>
        </SidebarInset>
      </SidebarProvider>
    </MenusProvider>
  );
}

import { Link } from "react-router-dom";

import { Command } from "lucide-react";

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { APP_CONFIG } from "@/config/app-config";
import { useMenus } from "@/hooks/use-menus";
import { useAuthStore } from "@/stores/auth/auth-provider";

import { NavMain } from "./nav-main";
import { NavUser } from "./nav-user";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const user = useAuthStore((s) => s.user);
  const { groups, isLoading, error, refreshMenus } = useMenus();

  // 侧边栏用户信息：优先使用认证用户，fallback 为默认值
  const navUser = user
    ? { nickname: user.nickname, email: user.email, avatar: user.avatar }
    : { nickname: "未登录", email: "", avatar: "" };

  return (
    <Sidebar {...props} collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton asChild>
              <Link to="/dashboard/default">
                <Command />
                <span className="font-semibold text-base">
                  {APP_CONFIG.name}
                </span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {isLoading ? (
          <div className="flex flex-col gap-2 p-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-full rounded-md" />
            ))}
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center gap-2 p-4 text-sidebar-muted text-sm">
            <p>菜单加载失败</p>
            <Button
              variant="outline"
              size="sm"
              className="text-foreground"
              onClick={refreshMenus}
            >
              重试
            </Button>
          </div>
        ) : (
          <NavMain items={groups} />
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={navUser} />
      </SidebarFooter>
    </Sidebar>
  );
}

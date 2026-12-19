import { EllipsisVertical, LogOut, UserRound } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";

import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { broadcastLogout } from "@/lib/auth-channel";
import { deleteAuthCookie } from "@/lib/cookie.client";
import { getInitials } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { logout } from "@/services/auth";

export function NavUser({
  user,
}: {
  readonly user: {
    readonly nickname: string;
    readonly email?: string;
    readonly avatar?: string;
  };
}) {
  const { isMobile } = useSidebar();
  const navigate = useNavigate();
  const clearAuth = useAuthStore((s) => s.clearAuth);

  const handleLogout = async () => {
    let serverLogoutFailed = false;
    try {
      await logout();
    } catch {
      // 后端登出失败时仍清除本地状态，但必须明确告知会话风险。
      // 删除可读的 CSRF Cookie，使下次 refresh 的 double-submit 校验失败，
      // 避免刷新页面后静默恢复会话。
      serverLogoutFailed = true;
      deleteAuthCookie("csrf_token");
    }

    clearAuth();
    broadcastLogout();
    if (serverLogoutFailed) {
      toast.error(
        "服务器登出失败，本地登录状态已清除；在共用设备上请关闭浏览器",
      );
    } else {
      toast.success("已退出登录");
    }
    void navigate("/auth/login");
  };

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="h-8 w-8 rounded-lg">
                <AvatarImage
                  src={user.avatar || undefined}
                  alt={user.nickname}
                />
                <AvatarFallback className="rounded-lg">
                  {getInitials(user.nickname)}
                </AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{user.nickname}</span>
                <span className="truncate text-sidebar-muted text-xs">
                  {user.email}
                </span>
              </div>
              <EllipsisVertical className="ml-auto size-4" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <Avatar className="h-8 w-8 rounded-lg">
                  <AvatarImage
                    src={user.avatar || undefined}
                    alt={user.nickname}
                  />
                  <AvatarFallback className="rounded-lg">
                    {getInitials(user.nickname)}
                  </AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{user.nickname}</span>
                  <span className="truncate text-sidebar-muted text-xs">
                    {user.email}
                  </span>
                </div>
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                void navigate("/account");
              }}
            >
              <UserRound />
              账户设置
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                void handleLogout();
              }}
            >
              <LogOut />
              退出登录
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

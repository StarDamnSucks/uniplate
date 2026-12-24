import { Link } from "react-router-dom";
import {
  Building2,
  FileClock,
  LogIn,
  Menu,
  ShieldCheck,
  Users,
} from "lucide-react";

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PERMISSIONS } from "@/config/permissions";
import { RecentActivity } from "./_components/recent-activity";
import { useAuthStore } from "@/stores/auth/auth-provider";
import { hasPermission } from "@/lib/permissions";

/** 工作台快捷入口（按权限过滤） */
const QUICK_LINKS = [
  {
    title: "用户管理",
    description: "账号、状态与基本信息",
    href: "/system/users",
    permission: PERMISSIONS.systemUserList,
    icon: Users,
  },
  {
    title: "角色管理",
    description: "角色权限与数据范围",
    href: "/system/roles",
    permission: PERMISSIONS.systemRoleList,
    icon: ShieldCheck,
  },
  {
    title: "菜单管理",
    description: "菜单、路由与权限标识",
    href: "/system/menus",
    permission: PERMISSIONS.systemMenuList,
    icon: Menu,
  },
  {
    title: "部门管理",
    description: "组织架构与部门层级",
    href: "/system/depts",
    permission: PERMISSIONS.systemDeptList,
    icon: Building2,
  },
  {
    title: "操作日志",
    description: "系统操作审计记录",
    href: "/system/logs/operation",
    permission: PERMISSIONS.monitorOperlogList,
    icon: FileClock,
  },
  {
    title: "登录日志",
    description: "用户登录与异常记录",
    href: "/system/logs/login",
    permission: PERMISSIONS.monitorLogininforList,
    icon: LogIn,
  },
] as const;

/**
 * 工作台首页
 *
 * 只展示当前登录用户信息和其有权访问的模块入口，
 * 不包含任何演示/假数据。
 */
export default function Page() {
  const user = useAuthStore((s) => s.user);
  const permissions = useAuthStore((s) => s.permissions);

  const canAccess = (permission: string) =>
    hasPermission(permissions, permission);

  const visibleLinks = QUICK_LINKS.filter((item) => canAccess(item.permission));

  // 优先展示角色名称；旧接口未返回 roleNames 时回退到 roleKey
  const roleLabels = user?.roleNames?.length ? user.roleNames : user?.roles;

  return (
    <div className="@container/main flex flex-col gap-4 md:gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="font-semibold text-2xl tracking-tight">
          你好，{user?.nickname || user?.username || "管理员"}
        </h1>
        <p className="text-muted-foreground text-sm">
          欢迎使用管理系统。可从下方选择需要处理的模块。
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">当前账号</CardTitle>
          <CardDescription>本次登录的账号与权限信息</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1">
            <div className="text-muted-foreground text-xs">用户名</div>
            <div className="font-medium text-sm">{user?.username || "-"}</div>
          </div>
          <div className="space-y-1">
            <div className="text-muted-foreground text-xs">昵称</div>
            <div className="font-medium text-sm">{user?.nickname || "-"}</div>
          </div>
          <div className="space-y-1">
            <div className="text-muted-foreground text-xs">角色</div>
            <div className="flex flex-wrap gap-1">
              {roleLabels?.length ? (
                roleLabels.map((role) => (
                  <Badge key={role} variant="secondary">
                    {role}
                  </Badge>
                ))
              ) : (
                <span className="text-muted-foreground text-sm">-</span>
              )}
            </div>
          </div>
        </CardContent>
      </Card>

      <RecentActivity />

      <div>
        <h2 className="mb-3 font-medium text-sm">快捷入口</h2>
        {visibleLinks.length === 0 ? (
          <Card className="border-dashed">
            <CardContent className="py-10 text-center text-muted-foreground text-sm">
              当前账号暂无可访问的功能模块，请联系管理员分配权限。
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleLinks.map((item) => {
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  to={item.href}
                  className="group rounded-lg border border-border bg-card p-4 transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex items-start gap-3">
                    <div className="rounded-md bg-muted p-2 text-muted-foreground group-hover:text-foreground">
                      <Icon className="size-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium text-sm">{item.title}</div>
                      <div className="truncate text-muted-foreground text-xs">
                        {item.description}
                      </div>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

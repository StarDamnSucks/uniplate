import type { NavGroup } from "./sidebar/sidebar-items";

/** 归一化路由路径：去掉尾斜杠（根路径保留 `/`） */
export function normalizeRoutePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || "/";
}

/** 页面标题与面包屑层级 */
export interface RouteMeta {
  title: string;
  /** 从顶层到直接父级的标题列表 */
  parents?: string[];
}

/** 静态路由元数据（后端菜单加载前的兜底） */
export const ROUTE_META: Record<string, RouteMeta> = {
  "/dashboard/default": { title: "工作台" },
  "/auth/login": { title: "登录" },
  "/auth/change-password": { title: "修改密码" },
  "/privacy": { title: "隐私政策" },
  "/system/users": {
    parents: ["系统管理"],
    title: "用户管理",
  },
  "/system/roles": {
    parents: ["系统管理"],
    title: "角色管理",
  },
  "/system/menus": {
    parents: ["系统管理"],
    title: "菜单管理",
  },
  "/system/depts": {
    parents: ["系统管理"],
    title: "部门管理",
  },
  "/system/feature-flags": {
    parents: ["系统管理"],
    title: "功能开关",
  },
  "/system/logs/operation": {
    parents: ["系统管理", "日志管理"],
    title: "操作日志",
  },
  "/system/logs/login": {
    parents: ["系统管理", "日志管理"],
    title: "登录日志",
  },
};

/**
 * 合并静态兜底与后端菜单生成的路由元数据
 *
 * 后端菜单命名优先（运维在后台改名后侧栏、面包屑、document.title 与页面
 * 标题同步变化）；静态 `ROUTE_META` 只负责后端菜单尚未加载或缺失时的兜底。
 */
export function mergeRouteMeta(
  groups: readonly NavGroup[],
  staticMeta: Record<string, RouteMeta> = ROUTE_META,
): Record<string, RouteMeta> {
  return { ...staticMeta, ...buildRouteMeta(groups) };
}

/**
 * 从动态菜单生成路由元数据
 *
 * 后端新增菜单时无需同步修改 ROUTE_META，面包屑与页面标题自动可用。
 */
export function buildRouteMeta(groups: readonly NavGroup[]) {
  const meta: Record<string, RouteMeta> = {};

  for (const group of groups) {
    for (const item of group.items) {
      if ("subItems" in item && item.subItems?.length) {
        for (const sub of item.subItems) {
          if (!sub.url || sub.url === "#") continue;
          meta[normalizeRoutePath(sub.url)] = {
            title: sub.title,
            parents: group.label ? [group.label, item.title] : [item.title],
          };
        }
        continue;
      }

      if (!("url" in item) || !item.url || item.url === "#") continue;
      const url = normalizeRoutePath(item.url);
      meta[url] = {
        title: item.title,
        ...(url === "/dashboard/default" || !group.label
          ? {}
          : { parents: [group.label] }),
      };
    }
  }

  return meta;
}

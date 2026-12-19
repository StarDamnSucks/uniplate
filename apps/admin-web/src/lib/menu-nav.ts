import { LayoutDashboard } from "lucide-react";
import type { LucideIcon } from "lucide-react";

import { getMenuIcon } from "@/lib/menu-icons";
import { parseMenuMeta } from "@/lib/menu-meta";
import { hasPermission } from "@/lib/permissions";
import { toSafeInternalPath } from "@/lib/url";
import type {
  NavGroup,
  NavMainItem,
  NavMainLinkItem,
  NavMainParentItem,
  NavSubItem,
} from "@/navigation/sidebar/sidebar-items";
import type { SysMenu } from "@/types/models";
import { MENU_TYPE, STATUS } from "@uniplate/contracts/client";

/** 前端硬编码的首页导航 —— 仅保留工作台入口，其余管理页面由后端动态控制 */
export const STATIC_NAV_GROUPS: NavGroup[] = [
  {
    id: "999", // 使用大 ID 避免与后端菜单 menuId=1 冲突
    label: "首页",
    items: [
      {
        id: "dashboard-default",
        title: "工作台",
        url: "/dashboard/default",
        icon: LayoutDashboard,
      },
    ],
  },
];

/** 从 metaInfo 中提取图标组件 */
function parseMenuIcon(menu: SysMenu): LucideIcon | undefined {
  const meta = parseMenuMeta(menu.metaInfo);
  const icon = meta["icon"];
  if (typeof icon === "string" && icon) {
    return getMenuIcon(icon);
  }
  return undefined;
}

/** 将单个菜单项转换为简单链接 */
function menuToLinkItem(menu: SysMenu): NavMainLinkItem {
  return {
    id: `menu-${menu.menuId}`,
    title: menu.menuName,
    url: toSafeInternalPath(menu.path),
    icon: parseMenuIcon(menu),
    disabled: menu.status !== STATUS.ENABLED,
  };
}

/** 将菜单项转换为可折叠父项（含子菜单） */
function menuToParentItem(
  menu: SysMenu,
  children: SysMenu[],
): NavMainParentItem {
  return {
    id: `menu-${menu.menuId}`,
    title: menu.menuName,
    icon: parseMenuIcon(menu),
    subItems: children.map((child): NavSubItem => {
      const childMeta = parseMenuMeta(child.metaInfo);
      return {
        id: `menu-${child.menuId}`,
        title: child.menuName,
        url: toSafeInternalPath(child.path),
        icon:
          typeof childMeta["icon"] === "string"
            ? getMenuIcon(childMeta["icon"])
            : undefined,
        disabled: child.status !== STATUS.ENABLED,
      };
    }),
  };
}

/** 将菜单项转换为前端 NavMainItem */
function menuItemToNavItem(menu: SysMenu, permissions: string[]): NavMainItem {
  if (menu.children && menu.children.length > 0) {
    const visibleChildren = menu.children.filter(
      (child) =>
        child.menuType !== MENU_TYPE.BUTTON &&
        hasPermission(permissions, child.permission),
    );

    if (visibleChildren.length === 0) return menuToLinkItem(menu);

    return menuToParentItem(menu, visibleChildren);
  }

  return menuToLinkItem(menu);
}

/**
 * 将后端 SysMenu 树转换为前端 NavGroup[]
 *
 * @param menus - 后端菜单树
 * @param permissions - 当前用户权限列表
 */
export function transformMenus(
  menus: SysMenu[],
  permissions: string[],
): NavGroup[] {
  const groups: NavGroup[] = [];

  for (const menu of menus) {
    // 跳过按钮类型（仅用于权限标识）
    if (menu.menuType === MENU_TYPE.BUTTON) continue;

    if (!hasPermission(permissions, menu.permission)) continue;

    if (menu.children && menu.children.length > 0) {
      const visibleChildren = menu.children.filter(
        (child) =>
          child.menuType !== MENU_TYPE.BUTTON &&
          hasPermission(permissions, child.permission),
      );

      if (visibleChildren.length === 0) continue;

      if (menu.menuType === MENU_TYPE.DIRECTORY) {
        const items: NavMainItem[] = visibleChildren.map((child) =>
          menuItemToNavItem(child, permissions),
        );
        groups.push({
          id: menu.menuId,
          label: menu.menuName,
          items,
        });
      } else {
        groups.push({
          id: menu.menuId,
          label: menu.menuName,
          items: [menuToParentItem(menu, visibleChildren)],
        });
      }
    } else {
      groups.push({
        id: menu.menuId,
        label: menu.menuName,
        items: [menuToLinkItem(menu)],
      });
    }
  }

  return groups;
}

/** 合并静态首页与后端动态菜单 */
export function buildMenuGroups(
  menus: SysMenu[],
  permissions: string[],
): NavGroup[] {
  const dynamicGroups = transformMenus(menus, permissions);
  return dynamicGroups.length === 0
    ? STATIC_NAV_GROUPS
    : [...STATIC_NAV_GROUPS, ...dynamicGroups];
}

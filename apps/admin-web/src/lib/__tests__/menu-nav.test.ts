import { describe, expect, it } from "vitest";

import { itemAt } from "@test/array";
import type { SysMenu } from "@/types/models";

import {
  buildMenuGroups,
  STATIC_NAV_GROUPS,
  transformMenus,
} from "../menu-nav";

function menu(partial: Partial<SysMenu>): SysMenu {
  return {
    menuId: "1",
    menuName: "",
    menuType: 1,
    metaInfo: "{}",
    parentId: "0",
    status: 1,
    orderNum: 1,
    createTime: "",
    updateTime: "",
    ...partial,
  };
}

describe("menu-nav", () => {
  it("目录应作为分组并过滤按钮与无权限子项", () => {
    const menus = [
      menu({
        menuId: "1",
        menuName: "系统管理",
        menuType: 0,
        children: [
          menu({
            menuId: "2",
            menuName: "用户管理",
            parentId: "1",
            permission: "system:user:list",
            path: "/system/users",
          }),
          menu({
            menuId: "3",
            menuName: "角色管理",
            parentId: "1",
            permission: "system:role:list",
            path: "/system/roles",
          }),
          menu({
            menuId: "4",
            menuName: "隐藏按钮",
            parentId: "1",
            menuType: 2,
          }),
        ],
      }),
    ];

    const groups = transformMenus(menus, ["system:user:list"]);
    expect(groups).toHaveLength(1);
    expect(itemAt(groups, 0).items).toHaveLength(1);
    expect(itemAt(itemAt(groups, 0).items, 0)).toMatchObject({
      title: "用户管理",
    });
  });

  it("非站内路径应回退为 #", () => {
    const groups = transformMenus(
      [
        menu({ menuId: "1", menuName: "外链", path: "javascript:alert(1)" }),
        menu({ menuId: "2", menuName: "协议相对", path: "//evil.example" }),
        menu({ menuId: "3", menuName: "正常", path: "/system/users" }),
      ],
      ["*:*:*"],
    );

    expect(itemAt(itemAt(groups, 0).items, 0)).toMatchObject({ url: "#" });
    expect(itemAt(itemAt(groups, 1).items, 0)).toMatchObject({ url: "#" });
    expect(itemAt(itemAt(groups, 2).items, 0)).toMatchObject({
      url: "/system/users",
    });
  });

  it("无动态菜单时应返回静态首页分组", () => {
    expect(buildMenuGroups([], [])).toBe(STATIC_NAV_GROUPS);
    expect(itemAt(buildMenuGroups([], []), 0).label).toBe("首页");
  });

  it("有动态菜单时应追加在静态首页之后", () => {
    const groups = buildMenuGroups(
      [menu({ menuId: "1", menuName: "独立页面", path: "/standalone" })],
      ["*:*:*"],
    );
    expect(groups.map((group) => group.label)).toEqual(["首页", "独立页面"]);
  });
});

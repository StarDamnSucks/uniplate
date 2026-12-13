import { describe, expect, it } from "vitest";

import type { SysMenu } from "@/services/menu";

import {
  collectAncestorIds,
  hasSelectedDescendant,
  pruneEmptyAncestors,
} from "../_components/roles-menu-utils";

function menu(menuId: string, children: SysMenu[] = []): SysMenu {
  return {
    menuId,
    menuName: menuId,
    menuType: 1,
    metaInfo: "{}",
    parentId: "0",
    status: 1,
    orderNum: 1,
    createTime: "",
    updateTime: "",
    children,
  };
}

describe("hasSelectedDescendant", () => {
  const tree = menu("root", [
    menu("child", [menu("grandchild", [menu("great-grandchild")])]),
  ]);

  it("应递归识别深层选中节点", () => {
    expect(hasSelectedDescendant(tree, new Set(["great-grandchild"]))).toBe(
      true,
    );
    expect(hasSelectedDescendant(tree, new Set(["grandchild"]))).toBe(true);
  });

  it("无选中后代时应返回 false", () => {
    expect(hasSelectedDescendant(tree, new Set(["other"]))).toBe(false);
    expect(hasSelectedDescendant(menu("leaf"), new Set(["leaf"]))).toBe(false);
  });
});

describe("collectAncestorIds", () => {
  const tree = menu("root", [
    menu("child", [menu("grandchild", [menu("great-grandchild")])]),
  ]);

  it("应返回目标节点的全部祖先", () => {
    expect(collectAncestorIds([tree], "great-grandchild")).toEqual([
      "root",
      "child",
      "grandchild",
    ]);
  });

  it("根节点或不存在节点应返回空数组", () => {
    expect(collectAncestorIds([tree], "root")).toEqual([]);
    expect(collectAncestorIds([tree], "missing")).toEqual([]);
  });
});

describe("pruneEmptyAncestors", () => {
  function dir(menuId: string, children: SysMenu[] = []): SysMenu {
    return { ...menu(menuId, children), menuType: 0 };
  }

  const tree = [
    dir("system", [menu("users"), menu("roles")]),
    dir("monitor", [menu("online")]),
  ];

  it("取消唯一子项后应回收仅用于补齐的目录", () => {
    // 场景：勾选 online 时自动补齐 monitor；取消 online 后 monitor 不该留下
    const pruned = pruneEmptyAncestors(tree, new Set(["monitor"]));

    expect([...pruned]).toEqual([]);
  });

  it("目录下仍有选中子项时应保留目录", () => {
    const pruned = pruneEmptyAncestors(tree, new Set(["system", "users"]));

    expect([...pruned].sort()).toEqual(["system", "users"]);
  });

  it("多层目录应逐层回收，保留仍有后代的祖先", () => {
    const nested = [dir("a", [dir("b", [menu("leaf")]), menu("other")])];

    // b 下无选中后代 → 回收 b；a 仍因 other 保留
    expect([
      ...pruneEmptyAncestors(nested, new Set(["a", "b", "other"])),
    ]).toEqual(["a", "other"]);
  });

  it("未发生变化时应返回原集合引用", () => {
    const selected = new Set(["system", "users"]);
    expect(pruneEmptyAncestors(tree, selected)).toBe(selected);
  });
});

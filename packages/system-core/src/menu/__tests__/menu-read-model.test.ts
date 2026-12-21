/**
 * @file 菜单读模型测试
 *
 * 锁定「写缓存之前完成映射」的约定：树里只能是 JSON 可往返的线上形态，
 * 不能残留 bigint/Date，否则缓存读回后类型与值会再次分叉。
 */

import {
  toMenuTree,
  toMenuWireRow,
  type MenuSelectRow,
} from "../menu-read-model";

/** 构造一条 MENU_SELECT 查询结果 */
function menuRow(overrides: Partial<MenuSelectRow> = {}): MenuSelectRow {
  const time = new Date("2026-01-01T00:00:00.000Z");
  return {
    menuId: 1n,
    menuName: "菜单",
    menuType: 0,
    orderNum: 0,
    routerName: "",
    parentId: 0n,
    path: null,
    permission: null,
    metaInfo: "{}",
    status: 1,
    remark: null,
    creatorId: null,
    createTime: time,
    updaterId: null,
    updateTime: time,
    deletedAt: null,
    ...overrides,
  };
}

describe("toMenuWireRow", () => {
  it("应把 bigint 与 Date 转成 JSON 线上形态", () => {
    const row = toMenuWireRow(
      menuRow({
        menuId: 7n,
        parentId: 3n,
        creatorId: 11n,
        updaterId: 12n,
        createTime: new Date("2026-02-03T04:05:06.789Z"),
        updateTime: new Date("2026-02-04T05:06:07.890Z"),
      }),
    );

    expect(row).toMatchObject({
      menuId: "7",
      parentId: "3",
      creatorId: "11",
      updaterId: "12",
      createTime: "2026-02-03T04:05:06.789Z",
      updateTime: "2026-02-04T05:06:07.890Z",
      deletedAt: null,
    });
  });

  it("可空字段保持 null 而不是字符串 \"null\"", () => {
    const row = toMenuWireRow(
      menuRow({ creatorId: null, updaterId: null, deletedAt: null }),
    );

    expect(row.creatorId).toBeNull();
    expect(row.updaterId).toBeNull();
    expect(row.deletedAt).toBeNull();
  });
});

describe("toMenuTree", () => {
  it("应按 parentId 构建嵌套树并保持排序", () => {
    const tree = toMenuTree([
      menuRow({ menuId: 1n, menuName: "System" }),
      menuRow({ menuId: 2n, parentId: 1n, menuName: "Users" }),
      menuRow({ menuId: 3n, parentId: 1n, menuName: "Roles" }),
      menuRow({ menuId: 4n, menuName: "Monitor" }),
    ]);

    expect(tree.map((node) => node.menuName)).toEqual(["System", "Monitor"]);
    expect(tree[0]?.menuId).toBe("1");
    expect(tree[0]?.children.map((node) => node.menuName)).toEqual([
      "Users",
      "Roles",
    ]);
  });

  it("整棵树必须是 JSON 可往返的线上形态（无 bigint/Date 残留）", () => {
    const tree = toMenuTree([
      menuRow({ menuId: 1n }),
      menuRow({ menuId: 2n, parentId: 1n }),
    ]);

    expect(JSON.parse(JSON.stringify(tree))).toEqual(tree);
  });
});

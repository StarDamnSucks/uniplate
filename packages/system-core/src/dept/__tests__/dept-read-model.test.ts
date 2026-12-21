/**
 * @file 部门读模型测试
 *
 * 锁定「写缓存之前完成映射」的约定：树里只能是 JSON 可往返的线上形态，
 * 不能残留 bigint/Date，否则缓存读回后类型与值会再次分叉。
 */

import {
  toDeptOptionTree,
  toDeptTree,
  toDeptWireRow,
  type DeptOptionSelectRow,
  type DeptSelectRow,
} from "../dept-read-model";

/** 构造一条 DEPT_SELECT 查询结果 */
function deptRow(overrides: Partial<DeptSelectRow> = {}): DeptSelectRow {
  const time = new Date("2026-01-01T00:00:00.000Z");
  return {
    deptId: 1n,
    parentId: 0n,
    ancestors: "0",
    deptName: "总部",
    orderNum: 0,
    leaderName: null,
    phone: null,
    email: null,
    status: 1,
    creatorId: null,
    createTime: time,
    updaterId: null,
    updateTime: time,
    deletedAt: null,
    ...overrides,
  };
}

/** 构造一条 DEPT_OPTION_SELECT 查询结果 */
function deptOptionRow(
  overrides: Partial<DeptOptionSelectRow> = {},
): DeptOptionSelectRow {
  return {
    deptId: 1n,
    deptName: "总部",
    parentId: 0n,
    ...overrides,
  };
}

describe("toDeptWireRow", () => {
  it("应把 bigint 与 Date 转成 JSON 线上形态", () => {
    const row = toDeptWireRow(
      deptRow({
        deptId: 7n,
        parentId: 3n,
        creatorId: 11n,
        updaterId: 12n,
        createTime: new Date("2026-02-03T04:05:06.789Z"),
        updateTime: new Date("2026-02-04T05:06:07.890Z"),
      }),
    );

    expect(row).toMatchObject({
      deptId: "7",
      parentId: "3",
      creatorId: "11",
      updaterId: "12",
      createTime: "2026-02-03T04:05:06.789Z",
      updateTime: "2026-02-04T05:06:07.890Z",
      deletedAt: null,
    });
  });

  it("可空字段保持 null 而不是字符串 \"null\"", () => {
    const row = toDeptWireRow(
      deptRow({
        leaderName: null,
        phone: null,
        email: null,
        creatorId: null,
        updaterId: null,
        deletedAt: null,
      }),
    );

    expect(row.leaderName).toBeNull();
    expect(row.phone).toBeNull();
    expect(row.email).toBeNull();
    expect(row.creatorId).toBeNull();
    expect(row.updaterId).toBeNull();
    expect(row.deletedAt).toBeNull();
  });
});

describe("toDeptTree", () => {
  it("应按 parentId 构建嵌套树并保持排序", () => {
    const tree = toDeptTree([
      deptRow({ deptId: 1n, deptName: "总部" }),
      deptRow({ deptId: 2n, parentId: 1n, deptName: "研发" }),
      deptRow({ deptId: 3n, parentId: 1n, deptName: "市场" }),
      deptRow({ deptId: 4n, deptName: "分部" }),
    ]);

    expect(tree.map((node) => node.deptName)).toEqual(["总部", "分部"]);
    expect(tree[0]?.deptId).toBe("1");
    expect(tree[0]?.children.map((node) => node.deptName)).toEqual([
      "研发",
      "市场",
    ]);
  });

  it("整棵树必须是 JSON 可往返的线上形态（无 bigint/Date 残留）", () => {
    const tree = toDeptTree([
      deptRow({ deptId: 1n }),
      deptRow({ deptId: 2n, parentId: 1n }),
    ]);

    expect(JSON.parse(JSON.stringify(tree))).toEqual(tree);
  });
});

describe("toDeptOptionTree", () => {
  it("应把选项行的 ID 转成字符串并构建树", () => {
    const tree = toDeptOptionTree([
      deptOptionRow({ deptId: 1n, deptName: "总部" }),
      deptOptionRow({ deptId: 2n, parentId: 1n, deptName: "研发" }),
    ]);

    expect(tree).toHaveLength(1);
    expect(tree[0]?.deptId).toBe("1");
    expect(tree[0]?.parentId).toBe("0");
    expect(tree[0]?.children.map((node) => node.deptName)).toEqual(["研发"]);
  });
});

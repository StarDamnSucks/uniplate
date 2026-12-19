/**
 * @file 树构建工具单元测试
 */

import { Logger } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildTree } from "../build-tree";

interface Node extends Record<string, unknown> {
  id: number | string | bigint;
  parentId: number | string | bigint | null;
  name: string;
  children?: Node[];
}

describe("buildTree", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("应按 parentId 构建嵌套树", () => {
    const tree = buildTree<Node>([
      { id: 1, parentId: 0, name: "root" },
      { id: 2, parentId: 1, name: "child-a" },
      { id: 3, parentId: 1, name: "child-b" },
      { id: 4, parentId: 2, name: "grandchild" },
    ]);

    expect(tree).toHaveLength(1);
    // 上方已断言仅有一个根节点
    expect(tree[0]!.children!.map((node) => node.name)).toEqual([
      "child-a",
      "child-b",
    ]);
    expect(tree[0]!.children![0]!.children![0]!.name).toBe("grandchild");
  });

  it("应支持自定义根值与 BigInt 字符串混合", () => {
    const tree = buildTree<Node>(
      [
        { id: 1n, parentId: null, name: "root" },
        { id: 2n, parentId: "1", name: "child" },
      ],
      "id",
      "parentId",
      { rootValue: "-1" },
    );

    expect(tree).toHaveLength(1);
    expect(tree[0]!.children![0]!.name).toBe("child");
  });

  it("严格模式下孤儿节点应抛错", () => {
    expect(() =>
      buildTree<Node>(
        [{ id: 2, parentId: 999, name: "orphan" }],
        "id",
        "parentId",
        { strict: true },
      ),
    ).toThrow("孤儿节点");
  });

  it("非严格模式孤儿节点应降级为根并聚合告警", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

    const tree = buildTree<Node>([
      { id: 2, parentId: 999, name: "orphan-a" },
      { id: 3, parentId: 998, name: "orphan-b" },
    ]);

    expect(tree).toHaveLength(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("2 个孤儿节点"));
  });

  it("成环节点应被排除并告警", () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});

    const tree = buildTree<Node>([
      { id: 1, parentId: 2, name: "a" },
      { id: 2, parentId: 1, name: "b" },
    ]);

    expect(tree).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("不可达节点"));
  });
});

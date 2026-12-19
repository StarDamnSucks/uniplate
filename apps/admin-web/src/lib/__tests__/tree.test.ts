import { describe, expect, it } from "vitest";

import { itemAt } from "@test/array";
import {
  collectSubtreeIds,
  filterTree,
  findTreeNode,
  flattenTree,
  pruneTree,
  type TreeAccessors,
} from "../tree";

interface Node {
  id: string;
  name: string;
  children?: Node[];
}

const accessors: TreeAccessors<Node> = {
  getId: (node) => node.id,
  getLabel: (node) => node.name,
  getChildren: (node) => node.children,
};

const tree: Node[] = [
  {
    id: "1",
    name: "总公司",
    children: [
      {
        id: "2",
        name: "技术部",
        children: [{ id: "3", name: "前端组", children: [] }],
      },
      { id: "4", name: "人事部", children: [] },
    ],
  },
];

describe("tree 工具", () => {
  it("flattenTree 应返回带层级的扁平节点", () => {
    expect(
      flattenTree(tree, accessors).map(({ id, label, level }) => ({
        id,
        label,
        level,
      })),
    ).toEqual([
      { id: "1", label: "总公司", level: 0 },
      { id: "2", label: "技术部", level: 1 },
      { id: "3", label: "前端组", level: 2 },
      { id: "4", label: "人事部", level: 1 },
    ]);
  });

  it("collectSubtreeIds 应包含自身及所有后代", () => {
    expect(new Set(collectSubtreeIds(itemAt(tree, 0), accessors))).toEqual(
      new Set(["1", "2", "3", "4"]),
    );
  });

  it("findTreeNode 应支持任意层级查找", () => {
    expect(findTreeNode(tree, "3", accessors)?.name).toBe("前端组");
    expect(findTreeNode(tree, "404", accessors)).toBeUndefined();
  });

  it("pruneTree 应删除命中节点及其整棵子树", () => {
    const result = pruneTree(tree, (node) => node.id === "2", accessors);
    expect(itemAt(result, 0).children?.map((child) => child.id)).toEqual(["4"]);
  });

  it("filterTree 应保留命中节点及其祖先", () => {
    const result = filterTree(
      tree,
      (node) => node.name.includes("前端"),
      accessors,
    );
    expect(result).toHaveLength(1);
    const root = itemAt(result, 0);
    expect(root.name).toBe("总公司");
    const tech = itemAt(root.children ?? [], 0);
    expect(tech.name).toBe("技术部");
    expect(itemAt(tech.children ?? [], 0).name).toBe("前端组");
    expect((root.children ?? [])[1]).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";

import { itemAt } from "@test/array";
import type { SysDept } from "@/services/dept";
import {
  collectDeptSubtreeIds,
  findDeptById,
} from "../_components/dept-form-utils";

const depts: SysDept[] = [
  {
    id: "1",
    deptName: "总公司",
    parentId: "0",
    ancestors: "0",
    orderNum: 1,
    status: 1,
    createTime: "",
    updateTime: "",
    children: [
      {
        id: "2",
        deptName: "技术部",
        parentId: "1",
        ancestors: "0,1",
        orderNum: 1,
        status: 1,
        createTime: "",
        updateTime: "",
        children: [
          {
            id: "3",
            deptName: "前端组",
            parentId: "2",
            ancestors: "0,1,2",
            orderNum: 1,
            status: 1,
            createTime: "",
            updateTime: "",
            children: [],
          },
        ],
      },
    ],
  },
];

describe("dept-form-utils", () => {
  it("collectDeptSubtreeIds 应包含自身及所有后代", () => {
    const root = itemAt(depts, 0);
    expect(new Set(collectDeptSubtreeIds(root))).toEqual(
      new Set(["1", "2", "3"]),
    );
  });

  it("findDeptById 应能从任意层级找到部门", () => {
    expect(findDeptById(depts, "3")?.deptName).toBe("前端组");
    expect(findDeptById(depts, "404")).toBeUndefined();
  });
});

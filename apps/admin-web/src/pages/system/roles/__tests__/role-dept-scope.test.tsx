/**
 * @file 角色自定义数据权限部门选择测试
 *
 * 重点覆盖大数据量下的有界渲染（虚拟化），以及勾选/重试交互。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { SysDeptOption } from "@/services/dept";
import { stubVirtualViewport } from "@test/virtual-viewport";

import { RoleDeptScope } from "../_components/role-dept-scope";

function buildDeptTree(count: number): SysDeptOption[] {
  return [
    {
      id: "1",
      deptName: "总公司",
      parentId: "0",
      children: Array.from({ length: count }, (_, index) => ({
        id: String(index + 2),
        deptName: `部门${index + 2}`,
        parentId: "1",
      })),
    },
  ];
}

describe("RoleDeptScope", () => {
  let restoreViewport: () => void;

  beforeAll(() => {
    restoreViewport = stubVirtualViewport();
  });
  afterAll(() => restoreViewport());

  it("一万个部门只渲染可视区行", () => {
    render(
      <RoleDeptScope
        deptTree={buildDeptTree(9999)}
        selectedDeptIds={new Set()}
        loading={false}
        error={false}
        onToggle={vi.fn()}
        onRetry={vi.fn()}
      />,
    );

    expect(screen.getAllByRole("checkbox").length).toBeLessThan(100);
    expect(screen.getByText("部门2")).toBeInTheDocument();
    expect(screen.queryByText("部门9999")).not.toBeInTheDocument();
  });

  it("勾选部门应回调对应部门 ID", async () => {
    const onToggle = vi.fn();
    render(
      <RoleDeptScope
        deptTree={buildDeptTree(10)}
        selectedDeptIds={new Set(["3"])}
        loading={false}
        error={false}
        onToggle={onToggle}
        onRetry={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByRole("checkbox", { name: "部门3" }));

    expect(onToggle).toHaveBeenCalledWith("3", false);
  });

  it("加载失败应提示并允许重试", async () => {
    const onRetry = vi.fn();
    render(
      <RoleDeptScope
        deptTree={[]}
        selectedDeptIds={new Set()}
        loading={false}
        error
        onToggle={vi.fn()}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("部门数据加载失败");
    await userEvent.click(screen.getByRole("button", { name: "重新加载" }));
    expect(onRetry).toHaveBeenCalled();
  });
});

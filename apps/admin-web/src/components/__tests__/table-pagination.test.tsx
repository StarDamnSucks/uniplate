/**
 * @file TablePagination 组件测试
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TablePagination } from "../table-pagination";

describe("TablePagination", () => {
  it("根容器应带 data-slot 与 py-4 间距", () => {
    const { container } = render(
      <TablePagination
        pageIndex={0}
        pageSize={10}
        total={50}
        totalPages={5}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    const root = container.querySelector('[data-slot="table-pagination"]');
    expect(root).toBeInTheDocument();
    expect(root?.className).toContain("py-4");
  });

  it("应显示分页信息", () => {
    render(
      <TablePagination
        pageIndex={0}
        pageSize={10}
        total={50}
        totalPages={5}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(screen.getByText(/第 1 \/ 5 页/)).toBeInTheDocument();
    expect(screen.getByText(/共 50 条/)).toBeInTheDocument();
  });

  it("点击当前页码不应重复触发翻页", async () => {
    const onPageChange = vi.fn();
    render(
      <TablePagination
        pageIndex={1}
        pageSize={10}
        total={50}
        totalPages={5}
        onPageChange={onPageChange}
        onPageSizeChange={vi.fn()}
      />,
    );

    // 当前页是第 2 页
    await userEvent.click(screen.getByRole("button", { name: "第 2 页" }));
    expect(onPageChange).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "第 3 页" }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });
});

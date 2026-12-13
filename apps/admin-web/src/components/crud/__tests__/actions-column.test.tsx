/**
 * @file createActionsColumn 单元测试
 *
 * 覆盖场景：
 * - 工厂函数返回正确的列定义结构
 * - 编辑按钮渲染
 * - 删除按钮渲染
 * - 额外操作按钮渲染
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  getCoreRowModel,
  useReactTable,
  flexRender,
} from "@tanstack/react-table";
import {
  createActionsColumn,
  createDropdownActionsColumn,
} from "../actions-column";

interface TestItem {
  id: number;
  name: string;
}

function renderActionsColumn(
  options: Parameters<typeof createActionsColumn<TestItem>>[0],
) {
  const column = createActionsColumn<TestItem>(options);
  const data: TestItem[] = [{ id: 1, name: "测试" }];

  function TableWrapper() {
    const table = useReactTable({
      data,
      columns: [column],
      getCoreRowModel: getCoreRowModel(),
    });

    const rows = table.getRowModel().rows;
    return (
      <table>
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((header) => (
                <th key={header.id}>
                  {header.isPlaceholder
                    ? null
                    : flexRender(
                        header.column.columnDef.header,
                        header.getContext(),
                      )}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return render(<TableWrapper />);
}

describe("createActionsColumn", () => {
  it("编辑按钮点击应触发回调", () => {
    const onEdit = vi.fn();
    renderActionsColumn({
      edit: { label: "编辑测试", onClick: onEdit },
    });
    fireEvent.click(screen.getByRole("button", { name: "编辑测试" }));
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, name: "测试" }),
    );
  });

  it("删除按钮点击应触发回调", () => {
    const onDelete = vi.fn();
    renderActionsColumn({
      delete: { label: "删除测试", onClick: onDelete },
    });
    fireEvent.click(screen.getByRole("button", { name: "删除测试" }));
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it("应渲染额外操作按钮", () => {
    const onExtra = vi.fn();
    renderActionsColumn({
      edit: { label: "编辑", onClick: vi.fn() },
      extraActions: [
        { label: "分配权限", icon: <span>x</span>, onClick: onExtra },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "分配权限" }));
    expect(onExtra).toHaveBeenCalledOnce();
  });

  it("无任何操作配置时应渲染空列", () => {
    // 不应抛出异常，操作列仅显示 header
    expect(() => renderActionsColumn({})).not.toThrow();
  });
});

function renderDropdownActionsColumn(
  options: Parameters<typeof createDropdownActionsColumn<TestItem>>[0],
) {
  const column = createDropdownActionsColumn<TestItem>(options);
  const data: TestItem[] = [{ id: 1, name: "测试" }];

  function TableWrapper() {
    const table = useReactTable({
      data,
      columns: [column],
      getCoreRowModel: getCoreRowModel(),
    });
    const rows = table.getRowModel().rows;
    return (
      <table>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td key={cell.id}>
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return render(<TableWrapper />);
}

describe("createDropdownActionsColumn", () => {
  it("点击触发器后应展示可见操作并触发回调", async () => {
    const onEdit = vi.fn();
    renderDropdownActionsColumn({
      getItemLabel: (item) => item.name,
      actions: [
        { key: "edit", label: "编辑用户", onClick: onEdit },
        {
          key: "delete",
          label: "删除用户",
          variant: "destructive",
          visible: () => false,
          onClick: vi.fn(),
        },
      ],
    });

    await userEvent.click(screen.getByRole("button", { name: "测试 的操作" }));
    expect(screen.getByText("编辑用户")).toBeInTheDocument();
    expect(screen.queryByText("删除用户")).not.toBeInTheDocument();

    await userEvent.click(screen.getByText("编辑用户"));
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, name: "测试" }),
    );
  });

  it("支持自定义触发器名称", () => {
    renderDropdownActionsColumn({
      getItemLabel: (item) => item.name,
      getActionLabel: (item) => `操作 ${item.name}`,
      actions: [{ key: "edit", label: "编辑", onClick: vi.fn() }],
    });
    expect(
      screen.getByRole("button", { name: "操作 测试" }),
    ).toBeInTheDocument();
  });
});

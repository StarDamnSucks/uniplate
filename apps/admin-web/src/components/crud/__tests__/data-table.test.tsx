/**
 * @file DataTable 组件测试
 *
 * 覆盖场景：
 * - 正常渲染数据行
 * - 加载中状态
 * - 空数据状态
 * - 自定义空/加载文案
 * - 分页组件渲染（含首页/末页按钮）
 * - 多页时分页信息显示
 * - 数据更新后内容验证
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import { DataTable } from "../data-table";

interface TestItem {
  id: number;
  name: string;
}

const columns: ColumnDef<TestItem>[] = [
  { accessorKey: "id", header: "ID" },
  { accessorKey: "name", header: "名称" },
];

const data: TestItem[] = [
  { id: 1, name: "测试1" },
  { id: 2, name: "测试2" },
];

function renderTable({
  data: tableData = data,
  total = data.length,
  loading = false,
  emptyText,
  loadingText,
  pageIndex,
  pageSize,
  totalPages,
  error,
  onRetry,
}: {
  data?: TestItem[];
  total?: number;
  loading?: boolean;
  emptyText?: string;
  loadingText?: string;
  pageIndex?: number;
  pageSize?: number;
  totalPages?: number;
  error?: string | null;
  onRetry?: () => void;
} = {}) {
  function TableWrapper() {
    const table = useReactTable({
      data: tableData,
      columns,
      getCoreRowModel: getCoreRowModel(),
      manualPagination: true,
      pageCount: Math.ceil(total / 10),
    });

    return (
      <DataTable
        table={table}
        total={total}
        loading={loading}
        error={error}
        onRetry={onRetry}
        emptyText={emptyText}
        loadingText={loadingText}
        pageIndex={pageIndex ?? 0}
        pageSize={pageSize ?? 10}
        totalPages={totalPages ?? Math.max(Math.ceil(total / 10), 1)}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />
    );
  }

  return render(<TableWrapper />);
}

describe("DataTable", () => {
  it("应正常渲染数据行", () => {
    renderTable();
    expect(screen.getByText("测试1")).toBeInTheDocument();
    expect(screen.getByText("测试2")).toBeInTheDocument();
    expect(screen.getByText("ID")).toBeInTheDocument();
    expect(screen.getByText("名称")).toBeInTheDocument();
  });

  it("应提供可访问的表格名称", () => {
    renderTable();
    expect(screen.getByRole("table", { name: "数据表格" })).toBeInTheDocument();
  });

  it("错误状态应使用 alert 语义", () => {
    renderTable({ error: "加载失败", data: [] });
    expect(screen.getByRole("alert")).toHaveTextContent("加载失败");
  });

  it("加载中时应显示加载文案", () => {
    renderTable({ loading: true, data: [] });
    expect(screen.getByText("正在加载数据...")).toBeInTheDocument();
  });

  it("加载中时应显示自定义加载文案", () => {
    renderTable({ loading: true, data: [], loadingText: "加载中..." });
    expect(screen.getByText("加载中...")).toBeInTheDocument();
  });

  it("请求失败时应显示错误与重试按钮", () => {
    const onRetry = vi.fn();
    renderTable({ data: [], total: 0, error: "加载失败", onRetry });
    expect(screen.getByText("加载失败")).toBeInTheDocument();
    screen.getByRole("button", { name: "重试" }).click();
    expect(onRetry).toHaveBeenCalled();
  });

  it("空数据时应显示空状态文案", () => {
    renderTable({ data: [], total: 0 });
    expect(screen.getByText("暂无数据")).toBeInTheDocument();
  });

  it("空数据时应显示自定义空状态文案", () => {
    renderTable({ data: [], total: 0, emptyText: "暂无用户数据" });
    expect(screen.getByText("暂无用户数据")).toBeInTheDocument();
  });

  it("空状态文案应带 status 角色并可被朗读", () => {
    renderTable({ data: [], total: 0, emptyText: "暂无用户数据" });
    expect(screen.getByRole("status")).toHaveTextContent("暂无用户数据");
  });

  it("应显示分页组件（含首页/末页按钮和页号）", () => {
    renderTable({ total: 50 });
    // 下一页
    expect(screen.getByRole("button", { name: /下一页/ })).toBeInTheDocument();
    // 首页
    expect(screen.getByRole("button", { name: /首页/ })).toBeInTheDocument();
    // 末页
    expect(screen.getByRole("button", { name: /末页/ })).toBeInTheDocument();
    // 分页信息：第 1 / 5 页，共 50 条
    expect(screen.getByText(/第 1 \/ 5 页/)).toBeInTheDocument();
    expect(screen.getByText(/共 50 条/)).toBeInTheDocument();
  });

  it("数据更新后应渲染新内容", () => {
    // 渲染第 1 页数据
    const { rerender } = render(
      <DataTableWrapper
        data={[{ id: 1, name: "第1页" }]}
        total={20}
        pageNum={1}
      />,
    );
    expect(screen.getByText("第1页")).toBeInTheDocument();

    // 更新为第 2 页数据（模拟翻页）
    rerender(
      <DataTableWrapper
        data={[{ id: 2, name: "第2页" }]}
        total={20}
        pageNum={2}
      />,
    );
    expect(screen.getByText("第2页")).toBeInTheDocument();
    // 确保旧数据不再显示
    expect(screen.queryByText("第1页")).not.toBeInTheDocument();
  });

  it("在第 1 页时首页按钮应禁用（opacity 类）", () => {
    renderTable({ total: 50, pageIndex: 0 });
    const firstBtn = screen.getByRole("button", { name: /首页/ });
    expect(firstBtn.className).toContain("opacity-50");
  });

  it("在末页时末页按钮应禁用", () => {
    renderTable({ total: 30, pageIndex: 2, totalPages: 3 });
    const lastBtn = screen.getByRole("button", { name: /末页/ });
    expect(lastBtn.className).toContain("opacity-50");
  });

  it("表头应使用紧凑中性样式", () => {
    renderTable();
    const head = screen.getByRole("columnheader", { name: "ID" });
    expect(head.className).toContain("px-4");
    expect(head.className).toContain("py-3");
    expect(head.className).toContain("font-medium");
    expect(head.className).toContain("text-muted-foreground");
  });

  it("单元格应使用 px-4 / py-1，数据行高为 48px", () => {
    renderTable();
    const cell = screen.getByRole("cell", { name: "测试1" });
    expect(cell.className).toContain("px-4");
    expect(cell.className).toContain("py-1");
    expect(cell.closest("tr")?.className).toContain("h-12");
  });
});

/** 辅助组件，支持通过 pageNum prop 模拟翻页后数据更新 */
function DataTableWrapper({
  data: tableData,
  total,
  pageNum,
}: {
  data: TestItem[];
  total: number;
  pageNum: number;
}) {
  function Inner() {
    const table = useReactTable({
      data: tableData,
      columns,
      getCoreRowModel: getCoreRowModel(),
      manualPagination: true,
      pageCount: Math.ceil(total / 10),
    });
    return (
      <DataTable
        table={table}
        total={total}
        pageIndex={(pageNum ?? 1) - 1}
        pageSize={10}
        totalPages={Math.max(Math.ceil(total / 10), 1)}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />
    );
  }
  return <Inner />;
}

/**
 * @file 通用数据表格组件
 *
 * 组合 DataTableShell（表格主体）与 TablePagination（分页），
 * 消除各 CRUD 页面中 7+ 处重复的 flexRender + Table/TableHeader/TableBody 模式。
 */
import { type Table as TableType } from "@tanstack/react-table";

import { DataTableShell } from "./data-table-shell";
import { TablePagination } from "@/components/table-pagination";

interface DataTableProps<T> {
  /** @tanstack/react-table 实例 */
  table: TableType<T>;
  /** 数据总数（分页用） */
  total: number;
  /** 加载中 */
  loading?: boolean | undefined;
  /** 空状态文本 */
  emptyText?: string | undefined;
  /** 加载中文本 */
  loadingText?: string | undefined;
  /** 加载失败提示 */
  error?: string | null | undefined;
  /** 重试回调 */
  onRetry?: (() => void) | undefined;
  /** 表格容器类名 */
  className?: string | undefined;
  /** 表格可访问名称 */
  tableLabel?: string | undefined;
  /** 是否隐藏分页（树形表格等无需分页的场景） */
  hidePagination?: boolean | undefined;
  /** 是否虚拟化数据行（树形表格等一次渲染整棵树的场景） */
  virtualRows?: boolean | undefined;
  /** 分页每页条数选项 */
  pageSizeOptions?: number[] | undefined;
  /** ── 分页控制（不由 TanStack table 管理，直连 params） ── */
  pageIndex?: number | undefined;
  pageSize?: number | undefined;
  totalPages?: number | undefined;
  onPageChange?: ((pageIndex: number) => void) | undefined;
  onPageSizeChange?: ((pageSize: number) => void) | undefined;
}

/**
 * 通用数据表格组件
 *
 * 封装表格渲染的标准流程：Header → Body（loading/empty/data）→ Pagination。
 * 支持自定义 loading/empty 文案和表格容器样式。
 *
 * @example
 * ```tsx
 * <DataTable
 *   table={table}
 *   total={total}
 *   loading={loading}
 *   emptyText="暂无用户数据"
 * />
 * ```
 */
export function DataTable<T>({
  table,
  total,
  loading = false,
  emptyText = "暂无数据",
  loadingText = "正在加载数据...",
  error = null,
  onRetry,
  className = "min-w-full",
  tableLabel = "数据表格",
  hidePagination = false,
  virtualRows = false,
  pageSizeOptions,
  pageIndex,
  pageSize,
  totalPages,
  onPageChange,
  onPageSizeChange,
}: DataTableProps<T>) {
  if (import.meta.env.DEV && !hidePagination && !onPageChange) {
    console.warn("[DataTable] 未传入 onPageChange，分页控件将保持禁用状态");
  }
  return (
    <div className="flex flex-1 flex-col" aria-busy={loading}>
      <DataTableShell
        table={table}
        loading={loading}
        emptyText={emptyText}
        loadingText={loadingText}
        error={error}
        onRetry={onRetry}
        className={className}
        tableLabel={tableLabel}
        virtualRows={virtualRows}
      />

      {!hidePagination && (
        <TablePagination
          pageIndex={pageIndex ?? 0}
          pageSize={pageSize ?? 10}
          total={total}
          totalPages={totalPages ?? 1}
          // 直接透传：未传回调时 TablePagination 会禁用分页控件（并在 DEV 告警），
          // 不要用空函数兜底，否则「漏传」会表现为按钮可点却无反应。
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          pageSizeOptions={pageSizeOptions}
        />
      )}
    </div>
  );
}

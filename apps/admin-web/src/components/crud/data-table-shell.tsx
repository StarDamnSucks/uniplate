import { useRef } from "react";
import { flexRender, type Table as TableType } from "@tanstack/react-table";

import { useVirtualRows } from "@/hooks/use-virtual-rows";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

interface DataTableShellProps<T> {
  table: TableType<T>;
  loading: boolean;
  emptyText: string;
  loadingText: string;
  error: string | null;
  onRetry?: (() => void) | undefined;
  className: string;
  tableLabel: string;
  /** 是否虚拟化数据行（树形表格等无分页的大数据量场景） */
  virtualRows?: boolean;
}

/**
 * 表格主体渲染
 *
 * 只负责 Table 的 header/body 与 loading/empty/error 状态，
 * 分页等外围职责留在 DataTable。
 */
export function DataTableShell<T>({
  table,
  loading,
  emptyText,
  loadingText,
  error,
  onRetry,
  className,
  tableLabel,
  virtualRows = false,
}: DataTableShellProps<T>) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const columns = table.getVisibleLeafColumns();
  const colCount = columns.length;
  const rows = table.getRowModel().rows;
  const virtualization = useVirtualRows({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: 48,
    enabled: virtualRows,
    getItemKey: (index) => rows[index]?.id ?? index,
  });
  const isVirtual = virtualization.mode === "virtual";
  const paddingTop = virtualization.items[0]?.start ?? 0;
  const lastItem = virtualization.items[virtualization.items.length - 1];
  const paddingBottom = lastItem ? virtualization.totalSize - lastItem.end : 0;
  const renderedRows = isVirtual
    ? virtualization.items.map((item) => ({ item, row: rows[item.index] }))
    : virtualization.mode === "full"
      ? rows.map((row) => ({ item: undefined, row }))
      : [];

  return (
    <Table
      className={className}
      aria-label={tableLabel}
      viewportRef={scrollRef}
      // 虚拟化后屏幕阅读器只看到部分行，用总行数与行序号补齐语义
      aria-rowcount={isVirtual ? rows.length + 1 : undefined}
    >
      <TableHeader className="sticky top-0 z-10 table-header-surface [&_tr]:border-t">
        {table.getHeaderGroups().map((headerGroup) => (
          <TableRow key={headerGroup.id}>
            {headerGroup.headers.map((header) => (
              <TableHead
                key={header.id}
                style={{ width: header.getSize() }}
                className={cn(
                  "px-4 py-3 font-medium text-muted-foreground text-xs",
                  (
                    header.column.columnDef.meta as
                      { className?: string } | undefined
                  )?.className,
                )}
              >
                {header.isPlaceholder
                  ? null
                  : flexRender(
                      header.column.columnDef.header,
                      header.getContext(),
                    )}
              </TableHead>
            ))}
          </TableRow>
        ))}
      </TableHeader>

      <TableBody>
        {error ? (
          <TableRow>
            <TableCell colSpan={colCount} className="h-28 px-4 text-center">
              <p role="alert" className="text-muted-foreground">
                {error}
              </p>
              {onRetry && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  onClick={onRetry}
                >
                  重试
                </Button>
              )}
            </TableCell>
          </TableRow>
        ) : loading ? (
          <>
            {Array.from({ length: 5 }).map((_, rowIndex) => (
              <TableRow key={rowIndex} className="h-12 hover:bg-transparent">
                {columns.map((column, columnIndex) => (
                  <TableCell
                    key={column.id}
                    style={{ width: column.getSize() }}
                    className="px-4 py-3"
                  >
                    {rowIndex === 0 && columnIndex === 0 && (
                      <span
                        role="status"
                        aria-live="polite"
                        className="sr-only"
                      >
                        {loadingText}
                      </span>
                    )}
                    <Skeleton className="h-4 w-full" />
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </>
        ) : rows.length ? (
          <>
            {isVirtual && paddingTop > 0 && (
              <tr aria-hidden style={{ height: paddingTop }}>
                <td colSpan={colCount} />
              </tr>
            )}
            {renderedRows.map(({ item, row }) =>
              row ? (
                <TableRow
                  key={row.id}
                  ref={item ? virtualization.measureElement : undefined}
                  data-index={item?.index}
                  aria-rowindex={item ? item.index + 2 : undefined}
                  className="h-12 hover:bg-muted/40"
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      style={{ width: cell.column.getSize() }}
                      className={cn(
                        "px-4 py-1 align-middle",
                        (
                          cell.column.columnDef.meta as
                            { className?: string } | undefined
                        )?.className,
                      )}
                    >
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext(),
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ) : null,
            )}
            {isVirtual && paddingBottom > 0 && (
              <tr aria-hidden style={{ height: paddingBottom }}>
                <td colSpan={colCount} />
              </tr>
            )}
          </>
        ) : (
          <TableRow>
            <TableCell
              colSpan={colCount}
              className="h-24 px-4 text-center text-muted-foreground"
            >
              <span role="status" aria-live="polite">
                {emptyText}
              </span>
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  );
}

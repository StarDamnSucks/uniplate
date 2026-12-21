import { flexRender, type Table as TableType } from "@tanstack/react-table";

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
}: DataTableShellProps<T>) {
  const columns = table.getVisibleLeafColumns();
  const colCount = columns.length;
  const rows = table.getRowModel().rows;

  return (
    <Table className={className} aria-label={tableLabel}>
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
          rows.map((row) => (
            <TableRow key={row.id} className="h-12 hover:bg-muted/40">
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
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </TableCell>
              ))}
            </TableRow>
          ))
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

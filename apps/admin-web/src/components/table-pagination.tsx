import { ChevronsLeft, ChevronsRight } from "lucide-react";

import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

interface TablePaginationProps {
  /** 当前页号（0-based） */
  pageIndex: number;
  /** 每页条数 */
  pageSize: number;
  /** 数据总数 */
  total: number;
  /** 总页数 */
  totalPages: number;
  /** 跳转页回调（pageIndex: 0-based）；未传入时分页控件禁用，避免「可点却无反应」 */
  onPageChange?: ((pageIndex: number) => void) | undefined;
  /** 切换每页条数回调；未传入时下拉框禁用 */
  onPageSizeChange?: ((pageSize: number) => void) | undefined;
  /** 每页条数选项 */
  pageSizeOptions?: number[] | undefined;
}

/**
 * 通用表格分页组件
 *
 * 直接通过 props 接收分页状态，不依赖 TanStack table。
 * 避免 TanStack 受控分页的"调用 setPageIndex → controlled prop 未更新 → 重置"循环。
 */
export function TablePagination({
  pageIndex,
  pageSize,
  total,
  totalPages,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 20, 30, 50],
}: TablePaginationProps) {
  const pageCount = Math.max(totalPages, 1);
  const currentPage = pageIndex + 1;
  // 未传回调时禁用分页：否则按钮可点却无反应，比直接禁用更难判断
  const pagingDisabled = !onPageChange;

  const canPreviousPage = pageIndex > 0;
  const canNextPage = pageIndex < pageCount - 1;

  // 计算显示哪些页码
  const getPageNumbers = () => {
    if (pageCount <= 3)
      return Array.from({ length: pageCount }, (_, i) => i + 1);
    if (currentPage <= 2) return [1, 2, 3];
    if (currentPage >= pageCount - 1)
      return [pageCount - 2, pageCount - 1, pageCount];
    return [currentPage - 1, currentPage, currentPage + 1];
  };
  const pageNumbers = getPageNumbers();
  const firstPageNumber = pageNumbers[0];
  const lastPageNumber = pageNumbers[pageNumbers.length - 1];

  return (
    <div
      data-slot="table-pagination"
      className="flex flex-col gap-3 border-t border-border/70 px-4 py-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="whitespace-nowrap text-muted-foreground text-sm">
        第 {currentPage} / {pageCount} 页，共 {total} 条
      </div>
      <div className="flex w-full items-center justify-between gap-4 sm:w-auto sm:justify-end">
        <Select
          value={`${pageSize}`}
          disabled={!onPageSizeChange}
          onValueChange={(value) => onPageSizeChange?.(Number(value))}
        >
          <SelectTrigger size="sm" className="w-20" aria-label="每页条数">
            <SelectValue />
          </SelectTrigger>
          <SelectContent side="top">
            <SelectGroup>
              {pageSizeOptions.map((size) => (
                <SelectItem key={size} value={`${size}`}>
                  {size}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Pagination className="mx-0 w-auto">
          <PaginationContent>
            {/* 第一页 */}
            <PaginationItem>
              <PaginationLink
                aria-label="首页"
                aria-disabled={!canPreviousPage || pagingDisabled}
                tabIndex={canPreviousPage && !pagingDisabled ? undefined : -1}
                className={
                  !canPreviousPage || pagingDisabled
                    ? "pointer-events-none opacity-50"
                    : undefined
                }
                onClick={(e) => {
                  e.preventDefault();
                  onPageChange?.(0);
                }}
              >
                <ChevronsLeft className="size-4" />
                <span className="sr-only">首页</span>
              </PaginationLink>
            </PaginationItem>
            {/* 上一页 */}
            <PaginationItem>
              <PaginationPrevious
                text=""
                aria-label="上一页"
                aria-disabled={!canPreviousPage || pagingDisabled}
                tabIndex={canPreviousPage && !pagingDisabled ? undefined : -1}
                className={
                  !canPreviousPage || pagingDisabled
                    ? "pointer-events-none opacity-50"
                    : undefined
                }
                onClick={(e) => {
                  e.preventDefault();
                  onPageChange?.(pageIndex - 1);
                }}
              />
            </PaginationItem>
            {/* 页码 */}
            {firstPageNumber !== undefined && firstPageNumber > 1 && (
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            )}
            {pageNumbers.map((p) => (
              <PaginationItem key={p}>
                <PaginationLink
                  isActive={currentPage === p}
                  aria-label={`第 ${p} 页`}
                  aria-disabled={currentPage === p || pagingDisabled}
                  onClick={(e) => {
                    e.preventDefault();
                    // 当前页重复点击不应再次请求同一页数据
                    if (currentPage === p || pagingDisabled) return;
                    onPageChange?.(p - 1);
                  }}
                >
                  {p}
                </PaginationLink>
              </PaginationItem>
            ))}
            {lastPageNumber !== undefined && lastPageNumber < pageCount && (
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            )}
            {/* 下一页 */}
            <PaginationItem>
              <PaginationNext
                text=""
                aria-label="下一页"
                aria-disabled={!canNextPage || pagingDisabled}
                tabIndex={canNextPage && !pagingDisabled ? undefined : -1}
                className={
                  !canNextPage || pagingDisabled
                    ? "pointer-events-none opacity-50"
                    : undefined
                }
                onClick={(e) => {
                  e.preventDefault();
                  onPageChange?.(pageIndex + 1);
                }}
              />
            </PaginationItem>
            {/* 最后一页 */}
            <PaginationItem>
              <PaginationLink
                aria-label="末页"
                aria-disabled={!canNextPage || pagingDisabled}
                tabIndex={canNextPage && !pagingDisabled ? undefined : -1}
                className={
                  !canNextPage || pagingDisabled
                    ? "pointer-events-none opacity-50"
                    : undefined
                }
                onClick={(e) => {
                  e.preventDefault();
                  onPageChange?.(pageCount - 1);
                }}
              >
                <ChevronsRight className="size-4" />
                <span className="sr-only">末页</span>
              </PaginationLink>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    </div>
  );
}

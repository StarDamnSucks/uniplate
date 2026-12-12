import { useCallback, useEffect, useRef } from "react";

/** 分页查询参数（至少包含 pageNum/pageSize） */
interface PageParams {
  pageNum?: number;
  pageSize?: number;
}

/** 分页控制结果 */
export interface PaginationControls {
  /** 当前页号（0-based） */
  pageIndex: number;
  /** 每页条数 */
  pageSize: number;
  /** 总页数 */
  totalPages: number;
  /** 跳转到指定页 */
  goToPage: (pageIndex: number) => void;
  /** 切换每页条数 */
  setPageSize: (pageSize: number) => void;
  /** 上一页 */
  previousPage: () => void;
  /** 下一页 */
  nextPage: () => void;
  /** 是否可上一页 */
  canPreviousPage: boolean;
  /** 是否可下一页 */
  canNextPage: boolean;
}

/**
 * 分页控制 Hook
 *
 * 直接管理 params → onParamsChange 的分页转换，不依赖 TanStack table 的受控 state。
 * 避免 TanStack table 受控分页的"调用 setPageIndex → controlled prop 未更新 → 重置"循环。
 *
 * @param params - 后端分页参数
 * @param onParamsChange - 参数更新回调
 * @param total - 数据总数（用于计算总页数）
 * @param defaultPageSize - 默认每页条数
 */
export function usePaginationChange<P extends PageParams>(
  params: P,
  onParamsChange: React.Dispatch<React.SetStateAction<P>>,
  total: number,
  defaultPageSize: number = 10,
): PaginationControls {
  const pageSize = params.pageSize ?? defaultPageSize;
  const pageIndex = (params.pageNum ?? 1) - 1;
  const totalPages = Math.max(Math.ceil(total / pageSize), 1);

  const onParamsChangeRef = useRef(onParamsChange);
  onParamsChangeRef.current = onParamsChange;

  // 删除末页数据后总数会变小（包括删空后的 total=0），当前页可能越界，
  // 应收敛到最后一页。第 1 页保持不动，避免初始加载时无意义地更新参数。
  useEffect(() => {
    const currentPage = params.pageNum ?? 1;
    if (total <= 0 && currentPage <= 1) return;
    if (currentPage > totalPages) {
      onParamsChangeRef.current((old) => ({
        ...old,
        pageNum: totalPages,
      }));
    }
  }, [params.pageNum, total, totalPages]);

  const goToPage = useCallback((newPageIndex: number) => {
    onParamsChangeRef.current((old) => ({
      ...old,
      pageNum: newPageIndex + 1,
    }));
  }, []);

  const setPageSize = useCallback((newPageSize: number) => {
    onParamsChangeRef.current((old) => ({
      ...old,
      pageSize: newPageSize,
      pageNum: 1,
    }));
  }, []);

  const previousPage = useCallback(() => {
    const current = pageIndex;
    if (current > 0) goToPage(current - 1);
  }, [pageIndex, goToPage]);

  const nextPage = useCallback(() => {
    const current = pageIndex;
    if (current < totalPages - 1) goToPage(current + 1);
  }, [pageIndex, totalPages, goToPage]);

  return {
    pageIndex,
    pageSize,
    totalPages,
    goToPage,
    setPageSize,
    previousPage,
    nextPage,
    canPreviousPage: pageIndex > 0,
    canNextPage: pageIndex < totalPages - 1,
  };
}

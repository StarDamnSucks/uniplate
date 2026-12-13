import { useCallback, useRef } from "react";

import { usePaginatedList, type BaseListParams } from "./use-paginated-list";

interface UseListOptions<T> {
  /** 数据获取函数（可选接收 AbortSignal） */
  fetcher: (signal?: AbortSignal) => Promise<T[]>;
  /** 错误提示文案 */
  errorMessage?: string;
  /** 是否自动请求，默认 true */
  enabled?: boolean;
}

/**
 * 通用列表 Hook（非分页）
 *
 * 适用于树形结构等不需要分页的数据。
 * 内部复用 usePaginatedList，统一错误文案类型、AbortController 与竞态保护。
 */
export function useList<T>({
  fetcher,
  errorMessage = "获取数据失败",
  enabled = true,
}: UseListOptions<T>) {
  // latest callback ref（L33）：见 use-paginated-list.ts 中的说明
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const fetchPage = useCallback(
    async (_params: BaseListParams, signal?: AbortSignal) => {
      const rows = await fetcherRef.current(signal);
      return { rows, total: rows.length };
    },
    [],
  );

  const { data, loading, error, refresh } = usePaginatedList<T, BaseListParams>(
    {
      fetcher: fetchPage,
      defaultParams: {},
      errorMessage,
      enabled,
    },
  );

  return { data, loading, error, refresh };
}

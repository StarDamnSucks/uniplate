import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/** 分页列表响应格式 */
interface PaginatedResponse<T> {
  rows: T[];
  total: number;
}

/** 分页查询参数基础类型 */
export interface BaseListParams {
  pageNum?: number;
  pageSize?: number;
  /** 服务端排序字段（需在该接口白名单内） */
  sortField?: string;
  /** 服务端排序方向 */
  sortOrder?: "asc" | "desc";
}

interface UsePaginatedListOptions<T, P extends BaseListParams> {
  /** 数据获取函数，可选接收 AbortSignal 用于取消请求 */
  fetcher: (params: P, signal?: AbortSignal) => Promise<PaginatedResponse<T>>;
  /** 默认查询参数 */
  defaultParams: P;
  /** 错误提示文案 */
  errorMessage?: string;
  /** 是否在参数变化时自动请求，默认 true */
  enabled?: boolean;
  /** 出错时只设置 error、不弹全局 toast，默认 false */
  silentError?: boolean;
}

/**
 * 通用分页列表 Hook
 * 封装了 loading / data / total / params / refresh 等分页列表常见逻辑
 * 内置竞态保护：通过 useEffect cleanup + 请求序列号确保旧请求不覆盖新数据
 */
export function usePaginatedList<T, P extends BaseListParams>({
  fetcher,
  defaultParams,
  errorMessage = "获取数据失败",
  enabled = true,
  silentError = false,
}: UsePaginatedListOptions<T, P>) {
  const [data, setData] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [params, setParams] = useState<P>(defaultParams);
  const [forceTick, setForceTick] = useState(0);
  const forceRefreshRef = useRef(false);

  // 使用 useRef 存储回调/配置，避免它们成为依赖导致重复请求。
  // 注意（L33）：这里在 render 期写入 ref 是 React 的「latest callback」用法，
  // 官方建议放在 effect 中。此处不改的原因：下面的请求 effect 与这里同处一次
  // 渲染、且按声明顺序先更新 ref 再读取，被丢弃的渲染不会产生任何副作用。
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const errorMessageRef = useRef(errorMessage);
  errorMessageRef.current = errorMessage;
  const silentErrorRef = useRef(silentError);
  silentErrorRef.current = silentError;

  // 请求序列号，每次请求递增
  const requestIdRef = useRef(0);
  const hasRequestedRef = useRef(false);

  // 将异步请求逻辑直接放在 useEffect 中
  // 使用 AbortController + cleanup（cancelled 标记）+ 请求序列号三重保护：
  // - AbortController：真正取消 HTTP 请求（解决 StrictMode 双重请求）
  // - cancelled：防止组件卸载后 setState
  // - requestId：确保只有最新请求的结果被应用
  useEffect(() => {
    // enabled=false 时阻止自动请求，但显式 refresh 仍应执行一次
    if (!enabled && !forceRefreshRef.current) {
      setLoading(false);
      return;
    }
    forceRefreshRef.current = false;
    hasRequestedRef.current = true;

    const abortController = new AbortController();
    const requestId = ++requestIdRef.current;
    let cancelled = false;

    setLoading(true);
    setError(null);

    fetcherRef
      .current(params, abortController.signal)
      .then((res) => {
        if (!cancelled && requestId === requestIdRef.current) {
          setData(res.rows);
          setTotal(res.total);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled && requestId === requestIdRef.current) {
          if (import.meta.env.DEV) {
            console.error(errorMessageRef.current, err);
          }
          // AbortError 是预期取消（StrictMode 双重 effect / 快速翻页），不 toast；
          // 但刷新锁超时是真实失败，必须提示，否则排队请求静默丢失。
          if (err instanceof DOMException && err.name === "AbortError") {
            if (
              (err as DOMException & { reason?: string }).reason ===
              "REFRESH_LOCK_TIMEOUT"
            ) {
              setError("会话刷新繁忙，请稍后重试");
              if (!silentErrorRef.current) {
                toast.error("会话刷新繁忙，请稍后重试");
              }
            }
            return;
          }
          // Axios CanceledError（AbortController 触发）
          if (err instanceof Error && err.message === "canceled") return;
          setError(errorMessageRef.current);
          // 失败时故意保留旧 total 与旧 data：
          // total=0 会让 usePaginationChange 把 pageNum 压回第 1 页并再发一次
          // 请求，但 data 仍是上一页的行，出现「第 1/1 页，共 0 条」却显示多行
          // 数据的矛盾状态，用户同时丢失当前页与筛选上下文。
          // 表格主体已用 error 态覆盖旧数据，分页继续显示旧页数即可。
          if (!silentErrorRef.current) {
            toast.error(errorMessageRef.current);
          }
        }
      })
      .finally(() => {
        if (!cancelled && requestId === requestIdRef.current) {
          setLoading(false);
        }
      });

    // cleanup: 取消请求 + 标记 unmounted
    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [params, enabled, forceTick]);

  const refresh = useCallback(() => {
    // 显式刷新：即使 enabled=false 也应请求一次
    forceRefreshRef.current = true;
    setForceTick((tick) => tick + 1);
  }, []);

  const isLoading = loading || (enabled && !hasRequestedRef.current);

  return {
    data,
    total,
    loading: isLoading,
    error,
    params,
    setParams,
    refresh,
  };
}

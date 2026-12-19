import { act, renderHook, waitFor } from "@testing-library/react";
import { toast } from "sonner";

import { itemAt } from "@test/array";
import { usePaginatedList } from "../use-paginated-list";

vi.mock("sonner", () => ({
  toast: { error: vi.fn() },
}));

describe("usePaginatedList", () => {
  const mockFetcher = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("初始加载数据", async () => {
    mockFetcher.mockResolvedValue({
      rows: [{ id: 1, name: "test" }],
      total: 1,
    });

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      }),
    );

    expect(result.current.loading).toBe(true);

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data).toEqual([{ id: 1, name: "test" }]);
    expect(result.current.total).toBe(1);
  });

  it("silentError 时不弹 toast 但仍设置错误", async () => {
    mockFetcher.mockRejectedValue(new Error("network error"));

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
        silentError: true,
      }),
    );

    await waitFor(() => expect(result.current.error).toBe("获取数据失败"));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("silentError 时刷新锁超时也不弹 toast", async () => {
    const abort = new DOMException("lock timeout", "AbortError");
    (abort as DOMException & { reason?: string }).reason =
      "REFRESH_LOCK_TIMEOUT";
    mockFetcher.mockRejectedValue(abort);

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
        silentError: true,
      }),
    );

    await waitFor(() =>
      expect(result.current.error).toBe("会话刷新繁忙，请稍后重试"),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("fetcher 报错时数据为空", async () => {
    mockFetcher.mockRejectedValue(new Error("network error"));

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      }),
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data).toEqual([]);
    expect(result.current.error).toBe("获取数据失败");
  });

  it("enabled=false 时 refresh 仍应请求一次", async () => {
    mockFetcher.mockResolvedValue({ rows: [{ id: "1" }], total: 1 });

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
        enabled: false,
      }),
    );

    expect(mockFetcher).not.toHaveBeenCalled();

    act(() => result.current.refresh());

    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(1));
  });

  it("先成功后失败时应保留旧 data/total/params", async () => {
    // 回归（v3 P2-3）：失败时清零 total 会让分页把 pageNum 压回 1 并再发一次请求，
    // 同时表格仍显示旧行，出现「第 1/1 页，共 0 条却有多行数据」。
    mockFetcher.mockResolvedValueOnce({ rows: [{ id: "1" }], total: 25 });
    mockFetcher.mockResolvedValueOnce({ rows: [{ id: "2" }], total: 25 });

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      }),
    );

    await waitFor(() => expect(result.current.data).toHaveLength(1));

    act(() => result.current.setParams((prev) => ({ ...prev, pageNum: 2 })));
    await waitFor(() => expect(result.current.params.pageNum).toBe(2));
    await waitFor(() => expect(result.current.data[0]).toEqual({ id: "2" }));

    const totalBefore = result.current.total;
    const dataBefore = result.current.data;

    mockFetcher.mockRejectedValueOnce(new Error("500"));
    act(() => result.current.refresh());

    await waitFor(() => expect(result.current.error).toBe("获取数据失败"));
    expect(result.current.total).toBe(totalBefore);
    expect(result.current.data).toBe(dataBefore);
    expect(result.current.params.pageNum).toBe(2);
  });

  it("enabled=false 不自动请求", () => {
    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
        enabled: false,
      }),
    );

    expect(mockFetcher).not.toHaveBeenCalled();
  });

  it("enabled=false 时初始 loading 应为 false", () => {
    mockFetcher.mockResolvedValue({ rows: [], total: 0 });
    const renders: boolean[] = [];

    renderHook(() => {
      const value = usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
        enabled: false,
      });
      renders.push(value.loading);
      return value;
    });

    expect(renders[0]).toBe(false);
    expect(mockFetcher).not.toHaveBeenCalled();
  });

  it("enabled=true 时首帧应处于 loading", async () => {
    mockFetcher.mockResolvedValue({ rows: [], total: 0 });
    const renders: boolean[] = [];

    const { result } = renderHook(() => {
      const value = usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      });
      renders.push(value.loading);
      return value;
    });

    expect(renders[0]).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it("enabled 由 false 变为 true 时应立即进入 loading", async () => {
    mockFetcher.mockResolvedValue({ rows: [], total: 0 });
    const renders: boolean[] = [];

    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => {
        const value = usePaginatedList({
          fetcher: mockFetcher,
          defaultParams: { pageNum: 1, pageSize: 10 },
          enabled,
        });
        renders.push(value.loading);
        return value;
      },
      { initialProps: { enabled: false } },
    );

    expect(renders[0]).toBe(false);

    renders.length = 0;
    rerender({ enabled: true });

    expect(renders[0]).toBe(true);
    await waitFor(() => expect(renders.at(-1)).toBe(false));
  });

  it("请求进行中关闭 enabled 应退出 loading", async () => {
    let resolveFetch!: (value: { rows: unknown[]; total: number }) => void;
    mockFetcher.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) =>
        usePaginatedList({
          fetcher: mockFetcher,
          defaultParams: { pageNum: 1, pageSize: 10 },
          enabled,
        }),
      { initialProps: { enabled: true } },
    );

    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(1));
    expect(result.current.loading).toBe(true);

    rerender({ enabled: false });
    await act(async () => {
      resolveFetch({ rows: [], total: 0 });
    });

    await waitFor(() => expect(result.current.loading).toBe(false));
  });

  it("refresh 重新请求", async () => {
    mockFetcher.mockResolvedValue({ rows: [], total: 0 });

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    result.current.refresh();
    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(2));
  });

  it("setParams 应触发重新请求", async () => {
    mockFetcher.mockResolvedValue({ rows: [], total: 0 });

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => {
      result.current.setParams((prev) => ({ ...prev, pageNum: 2 }));
    });

    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(2));
    expect(itemAt(mockFetcher.mock.calls, 1)[0].pageNum).toBe(2);
  });

  it("total 应跨刷新正确追踪", async () => {
    mockFetcher.mockResolvedValueOnce({ rows: [{ id: 1 }], total: 1 });

    const { result } = renderHook(() =>
      usePaginatedList({
        fetcher: mockFetcher,
        defaultParams: { pageNum: 1, pageSize: 10 },
      }),
    );

    await waitFor(() => expect(result.current.total).toBe(1));

    mockFetcher.mockResolvedValueOnce({
      rows: [{ id: 1 }, { id: 2 }],
      total: 2,
    });
    result.current.refresh();
    await waitFor(() => expect(result.current.total).toBe(2));
  });
});

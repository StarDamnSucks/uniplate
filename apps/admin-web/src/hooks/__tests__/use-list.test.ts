import { renderHook, waitFor } from "@testing-library/react";
import { itemAt } from "@test/array";
import { useList } from "../use-list";

describe("useList", () => {
  const mockFetcher = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("初始加载数据", async () => {
    mockFetcher.mockResolvedValue([{ id: 1 }, { id: 2 }]);

    const { result } = renderHook(() => useList({ fetcher: mockFetcher }));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data).toEqual([{ id: 1 }, { id: 2 }]);
  });

  it("fetcher 报错时数据为空", async () => {
    mockFetcher.mockRejectedValue(new Error("fail"));

    const { result } = renderHook(() => useList({ fetcher: mockFetcher }));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.data).toEqual([]);
  });

  it("enabled=false 不自动请求", () => {
    const { result } = renderHook(() =>
      useList({ fetcher: mockFetcher, enabled: false }),
    );

    expect(mockFetcher).not.toHaveBeenCalled();
  });

  it("错误状态应为提示文案（与分页 Hook 一致）", async () => {
    mockFetcher.mockRejectedValue(new Error("fail"));

    const { result } = renderHook(() => useList({ fetcher: mockFetcher }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe("获取数据失败");
  });

  it("fetcher 应收到 AbortSignal", async () => {
    mockFetcher.mockResolvedValue([]);

    renderHook(() => useList({ fetcher: mockFetcher }));

    await waitFor(() => expect(mockFetcher).toHaveBeenCalled());
    expect(itemAt(mockFetcher.mock.calls, 0)[0]).toBeInstanceOf(AbortSignal);
  });

  it("refresh 应重新请求", async () => {
    mockFetcher.mockResolvedValue([{ id: 1 }]);

    const { result } = renderHook(() => useList({ fetcher: mockFetcher }));

    await waitFor(() => expect(result.current.loading).toBe(false));

    result.current.refresh();
    await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(2));
  });

  it("空数组响应应正确处理", async () => {
    mockFetcher.mockResolvedValue([]);

    const { result } = renderHook(() => useList({ fetcher: mockFetcher }));

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toEqual([]);
  });
});

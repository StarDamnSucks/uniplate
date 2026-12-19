/**
 * @file usePaginationChange Hook 测试
 *
 * 覆盖场景：
 * - 初始分页状态映射（pageNum/pageIndex/pageSize/totalPages）
 * - goToPage / setPageSize / previousPage / nextPage 更新 params
 * - 首/末页边界条件（canPreviousPage / canNextPage）
 * - pageSize 自定义
 */
import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { itemAt } from "@test/array";
import { usePaginationChange } from "../use-pagination-change";

describe("usePaginationChange", () => {
  it("初始分页应映射自 params", () => {
    const params = { pageNum: 2, pageSize: 20 };
    const onParamsChange = vi.fn();
    const { result } = renderHook(() =>
      usePaginationChange(params, onParamsChange, 50),
    );

    expect(result.current.pageIndex).toBe(1); // pageNum=2 → 0-based=1
    expect(result.current.pageSize).toBe(20);
    expect(result.current.totalPages).toBe(3); // ceil(50/20)=3
    expect(result.current.canPreviousPage).toBe(true);
    expect(result.current.canNextPage).toBe(true);
  });

  it("goToPage 应通过 onParamsChange 更新 pageNum", () => {
    const params = { pageNum: 1, pageSize: 10 };
    let updatedParams = { ...params };
    const onParamsChange = vi.fn().mockImplementation((updater) => {
      if (typeof updater === "function") {
        updatedParams = updater(updatedParams);
      }
    });
    const { result } = renderHook(() =>
      usePaginationChange(params, onParamsChange, 30),
    );

    act(() => {
      result.current.goToPage(2); // 跳转到第 3 页（0-based=2）
    });

    expect(onParamsChange).toHaveBeenCalled();
    expect(updatedParams.pageNum).toBe(3);
  });

  it("setPageSize 应将 pageNum 重置为 1", () => {
    const params = { pageNum: 3, pageSize: 10 };
    let updatedParams = { ...params };
    const onParamsChange = vi.fn().mockImplementation((updater) => {
      if (typeof updater === "function") {
        updatedParams = updater(updatedParams);
      }
    });
    const { result } = renderHook(() =>
      usePaginationChange(params, onParamsChange, 50),
    );

    act(() => {
      result.current.setPageSize(20);
    });

    expect(updatedParams.pageSize).toBe(20);
    expect(updatedParams.pageNum).toBe(1);
  });

  it("总数缩小导致当前页越界时应收敛到最后一页", () => {
    const params = { pageNum: 5, pageSize: 10 };
    const onParamsChange = vi.fn();

    renderHook(() => usePaginationChange(params, onParamsChange, 10));

    expect(onParamsChange).toHaveBeenCalledTimes(1);
    const updater = itemAt(onParamsChange.mock.calls, 0)[0] as (
      old: typeof params,
    ) => typeof params;
    expect(updater(params).pageNum).toBe(1);
  });

  it("删空数据（total=0）时非首页应收敛到第 1 页", () => {
    const params = { pageNum: 2, pageSize: 10 };
    const onParamsChange = vi.fn();

    renderHook(() => usePaginationChange(params, onParamsChange, 0));

    expect(onParamsChange).toHaveBeenCalledTimes(1);
    const updater = itemAt(onParamsChange.mock.calls, 0)[0] as (
      old: typeof params,
    ) => typeof params;
    expect(updater(params).pageNum).toBe(1);
  });

  it("previousPage 不应越过第 1 页", () => {
    const params = { pageNum: 2, pageSize: 10 };
    let updatedParams = { ...params };
    const onParamsChange = vi.fn().mockImplementation((updater) => {
      if (typeof updater === "function") {
        updatedParams = updater(updatedParams);
      }
    });
    const { result } = renderHook(() =>
      usePaginationChange(params, onParamsChange, 50),
    );

    expect(result.current.canPreviousPage).toBe(true);
    act(() => {
      result.current.previousPage();
    });
    expect(updatedParams.pageNum).toBe(1);
  });

  it("nextPage 不应越过最后一页", () => {
    const params = { pageNum: 5, pageSize: 10 };
    let updatedParams = { ...params };
    const onParamsChange = vi.fn().mockImplementation((updater) => {
      if (typeof updater === "function") {
        updatedParams = updater(updatedParams);
      }
    });
    const { result } = renderHook(() =>
      usePaginationChange(params, onParamsChange, 50),
    );

    expect(result.current.canNextPage).toBe(false);
    // canNextPage=false，nextPage 不应触发更新
    act(() => {
      result.current.nextPage();
    });
    expect(onParamsChange).not.toHaveBeenCalled();
  });

  it("首页和末页的 canPreviousPage / canNextPage 边界正确", () => {
    // 第一页
    const { result: r1 } = renderHook(() =>
      usePaginationChange({ pageNum: 1, pageSize: 10 }, vi.fn(), 50),
    );
    expect(r1.current.canPreviousPage).toBe(false);
    expect(r1.current.canNextPage).toBe(true);

    // 最后一页（第 5 页）
    const { result: r5 } = renderHook(() =>
      usePaginationChange({ pageNum: 5, pageSize: 10 }, vi.fn(), 50),
    );
    expect(r5.current.canPreviousPage).toBe(true);
    expect(r5.current.canNextPage).toBe(false);
  });

  it("未提供 pageSize 时应使用默认值", () => {
    const params = { pageNum: 1 };
    const onParamsChange = vi.fn();
    const { result } = renderHook(() =>
      usePaginationChange(params, onParamsChange, 0),
    );

    expect(result.current.pageSize).toBe(10);
  });

  it("totalPages 为 1 时不应显示上一页/下一页", () => {
    const { result } = renderHook(() =>
      usePaginationChange({ pageNum: 1, pageSize: 10 }, vi.fn(), 5),
    );

    expect(result.current.totalPages).toBe(1);
    expect(result.current.canPreviousPage).toBe(false);
    expect(result.current.canNextPage).toBe(false);
  });
});

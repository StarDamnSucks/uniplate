/**
 * @file useVirtualRows 单元测试
 *
 * 覆盖视口尚未完成测量时的兜底行为：@tanstack/virtual-core 的 layoutEffect
 * 与 React 渲染可能时序错位（如 Radix DialogContent 延迟挂载），
 * scrollRect 长时间保持 null 且不触发 onChange，此时必须退回全量渲染，
 * 不能停在 pending 让调用方返回 null（会造成内容空白 + 容器高度 0 死锁）。
 */
import { renderHook } from "@testing-library/react";

import { useVirtualRows } from "../use-virtual-rows";

vi.mock("@tanstack/react-virtual", () => {
  function useMockVirtualizer(options: { count: number }) {
    return {
      scrollRect: null,
      scrollElement: null,
      getVirtualItems: () => [],
      getTotalSize: () => options.count * 34,
      measureElement: vi.fn(),
    };
  }

  return { useVirtualizer: useMockVirtualizer };
});

describe("useVirtualRows", () => {
  it("视口尚未测量（scrollRect 为 null）时应退回 full 而非停在 pending", () => {
    const viewport = document.createElement("div");
    const { result, rerender } = renderHook(() =>
      useVirtualRows({
        count: 3,
        getScrollElement: () => viewport,
        estimateSize: 34,
      }),
    );

    expect(result.current.mode).toBe("full");
    expect(result.current.totalSize).toBe(3 * 34);

    rerender();
    expect(result.current.mode).toBe("full");
  });
});

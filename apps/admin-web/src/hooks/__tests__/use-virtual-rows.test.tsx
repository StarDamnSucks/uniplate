/**
 * @file useVirtualRows 单元测试
 *
 * 覆盖视口长期未测量时的兜底行为：@tanstack/virtual-core 的 layoutEffect
 * 与 React 渲染可能时序错位（如 Radix DialogContent 延迟挂载），
 * scrollRect 保持 null 且不触发 onChange；pending 必须有超时兜底，
 * 否则调用方返回 null 会造成「内容空白 + 容器高度 0」死锁。
 */
import { act, renderHook } from "@testing-library/react";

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
  it("视口长期未测量时应从 pending 超时兜底到 full，避免永久留白", () => {
    vi.useFakeTimers();
    try {
      const viewport = document.createElement("div");
      const { result } = renderHook(() =>
        useVirtualRows({
          count: 3,
          getScrollElement: () => viewport,
          estimateSize: 34,
        }),
      );

      expect(result.current.mode).toBe("pending");
      expect(result.current.totalSize).toBe(3 * 34);

      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(result.current.mode).toBe("full");
    } finally {
      vi.useRealTimers();
    }
  });
});

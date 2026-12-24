/**
 * @file 长列表虚拟化
 *
 * 树形表格与权限弹窗一次要展示整棵树（几千到上万节点），全量渲染会让
 * DOM 节点数和「一次勾选整树重渲染」的开销失控。这里基于
 * @tanstack/react-virtual 只渲染可视区附近的行。
 */
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";

interface UseVirtualRowsOptions {
  /** 总行数 */
  count: number;
  /** 滚动容器（虚拟化的视口） */
  getScrollElement: () => HTMLElement | null;
  /** 行高预估值（px）；行高固定时即实际值 */
  estimateSize: number;
  /** 视口外额外渲染的行数 */
  overscan?: number;
  /** 是否启用（加载中、错误态等不虚拟化） */
  enabled?: boolean;
  /** 行 key（默认按索引） */
  getItemKey?: (index: number) => string | number;
}

/**
 * 渲染模式
 *
 * - virtual：视口高度已知，只渲染可视区附近的行
 * - full：未启用、视口高度为 0（jsdom、隐藏面板）或视口尚未测量，退回全量渲染
 */
export type VirtualRowsMode = "virtual" | "full";

export interface VirtualRows {
  mode: VirtualRowsMode;
  /** 可视区附近需要渲染的行 */
  items: VirtualItem[];
  /** 全部行的滚动总高度 */
  totalSize: number;
  /** 传给行元素的 ref（元素需带 data-index），用于动态修正行高 */
  measureElement: (node: Element | null) => void;
}

/**
 * 可视区行虚拟化
 *
 * 视口尚未测量（virtualizer.scrollRect 为 null）时退回 full 而不是停在
 * pending：Radix DialogContent 等延迟挂载的容器中，virtual-core 的
 * layoutEffect 可能与 React 渲染时序错位，scrollRect 长时间保持 null；
 * 调用方若对 pending 返回 null，会出现「内容空白 + 容器高度 0」死锁。
 *
 * jsdom 等环境量不到视口高度时同样返回 full，让小数据集测试保持原有行为。
 */
export function useVirtualRows({
  count,
  getScrollElement,
  estimateSize,
  overscan = 8,
  enabled = true,
  getItemKey,
}: UseVirtualRowsOptions): VirtualRows {
  const virtualizer = useVirtualizer({
    count,
    getScrollElement,
    estimateSize: () => estimateSize,
    overscan,
    enabled,
    // exactOptionalPropertyTypes 下不能显式传 undefined
    ...(getItemKey ? { getItemKey } : {}),
    // 量不到行高（jsdom）时退回预估值，避免把行高记成 0 导致全部塌陷
    measureElement: (node) =>
      node.getBoundingClientRect().height || estimateSize,
  });

  const scrollRect = virtualizer.scrollRect;
  const mode: VirtualRowsMode =
    enabled && scrollRect !== null && scrollRect.height > 0 && count > 0
      ? "virtual"
      : "full";

  return {
    mode,
    items: mode === "virtual" ? virtualizer.getVirtualItems() : [],
    totalSize: virtualizer.getTotalSize(),
    measureElement: virtualizer.measureElement,
  };
}

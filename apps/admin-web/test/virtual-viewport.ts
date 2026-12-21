/**
 * @file 虚拟化测试辅助
 *
 * jsdom 没有布局，滚动容器的 clientHeight 恒为 0，虚拟化会安全退回全量渲染。
 * 需要验证「只渲染可视区」的用例先调用本函数，给滚动容器伪造一个视口高度。
 */

/** 默认伪造的视口高度（px），足够放下若干行表格行 */
const DEFAULT_VIEWPORT_HEIGHT = 400;

/**
 * 伪造滚动容器视口高度
 *
 * 只匹配带 data-virtual-viewport 的容器与表格滚动容器（data-slot="table-container"），
 * 其余元素保持 jsdom 默认值，避免影响行高测量。
 *
 * @param height - 伪造的视口高度（px）
 * @returns 恢复原始实现的函数
 */
export function stubVirtualViewport(
  height = DEFAULT_VIEWPORT_HEIGHT,
): () => void {
  const original = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "clientHeight",
  );
  Object.defineProperty(Element.prototype, "clientHeight", {
    configurable: true,
    get(this: Element) {
      const isViewport =
        this.hasAttribute("data-virtual-viewport") ||
        this.getAttribute("data-slot") === "table-container";
      // jsdom 没有布局，其余元素的 clientHeight 本来就是 0
      return isViewport ? height : 0;
    },
  });

  return () => {
    if (original) {
      Object.defineProperty(Element.prototype, "clientHeight", original);
    }
  };
}

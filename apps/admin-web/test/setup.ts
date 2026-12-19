import "@testing-library/jest-dom/vitest";
import { server } from "./mocks/server";
import { beforeAll, afterAll, afterEach } from "vitest";

// 抑制测试中已知的控制台噪音（错误路径测试、React act 警告等）
const originalConsoleError = console.error;

/** 将 console.error 的首个参数安全转为字符串，保留原始错误信息 */
function formatConsoleArg(value: unknown): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "symbol"
  ) {
    return String(value);
  }
  return "";
}

beforeAll(() => {
  console.error = (...args: unknown[]) => {
    const msg = formatConsoleArg(args[0]);
    // 保留真正的意外错误，抑制已知噪音
    // 注意：抑制的噪音均来自已知的测试场景（如错误路径测试、jsdom 未实现 API），
    // 如果新增测试发现真实验证失败被抑制，请调整匹配范围。
    if (
      // jsdom 未实现 localStorage/cookie（不影响测试行为）
      msg.includes("[localStorage]") ||
      msg.includes("[cookie]") ||
      // 来自 hooks 中 console.error + toast.error 的错误路径测试
      // （useList/usePaginatedList 在错误路径测试中会调用 toast.error(errorMessage)）
      msg.includes("获取数据失败") ||
      // jsdom 未实现的表单 API
      msg.includes("Not implemented: HTMLFormElement.requestSubmit") ||
      // React act 相关警告（已知无害，在 Testing Library 最佳实践中建议抑制）
      msg.includes("inside a test was not wrapped in act")
    ) {
      return;
    }
    originalConsoleError(...args);
  };
});
afterAll(() => {
  console.error = originalConsoleError;
});

beforeAll(() => server.listen({ onUnhandledRequest: "bypass" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

// jsdom 未实现 ResizeObserver（Radix use-size 等组件依赖）
if (!("ResizeObserver" in globalThis)) {
  class ResizeObserverMock {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = ResizeObserverMock;
}

// jsdom 未实现 Pointer Capture（Radix Select/菜单交互依赖）
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false;
}
if (!Element.prototype.setPointerCapture) {
  Element.prototype.setPointerCapture = () => {};
}
if (!Element.prototype.releasePointerCapture) {
  Element.prototype.releasePointerCapture = () => {};
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

/**
 * @file 错误边界组件测试
 *
 * 测试 ErrorBoundary：
 * - 正常渲染子组件
 * - 捕获子组件渲染异常
 * - 自定义 fallback
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { ErrorBoundary } from "../error-boundary";

function BuggyComponent({ shouldThrow = true }: { shouldThrow?: boolean }) {
  if (shouldThrow) {
    throw new Error("Test error");
  }
  return <div>Normal Content</div>;
}

describe("ErrorBoundary", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("正常渲染子组件", () => {
    render(
      <ErrorBoundary>
        <div>Normal Content</div>
      </ErrorBoundary>,
    );
    expect(screen.getByText("Normal Content")).toBeInTheDocument();
  });

  it("捕获子组件异常并显示 fallback", () => {
    render(
      <ErrorBoundary>
        <BuggyComponent />
      </ErrorBoundary>,
    );
    expect(screen.getByText("页面出错了")).toBeInTheDocument();
    expect(screen.getByText("重试")).toBeInTheDocument();
    expect(screen.getByText("返回首页")).toBeInTheDocument();
  });

  it("chunk 加载失败时应提示刷新页面", () => {
    function ChunkBug(): null {
      throw new Error("Failed to fetch dynamically imported module");
    }

    render(
      <ErrorBoundary>
        <ChunkBug />
      </ErrorBoundary>,
    );
    expect(screen.getByText("页面资源加载失败")).toBeInTheDocument();
    expect(screen.getByText("刷新页面")).toBeInTheDocument();
    expect(screen.queryByText("重试")).not.toBeInTheDocument();
  });

  it("支持自定义 fallback", () => {
    render(
      <ErrorBoundary fallback={<div>Custom Error UI</div>}>
        <BuggyComponent />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Custom Error UI")).toBeInTheDocument();
  });
});

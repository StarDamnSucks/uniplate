/**
 * @file LogCleanupStatus 测试
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { LogCleanupTaskResponse } from "@/types/api";
import { LogCleanupStatus } from "../log-cleanup-status";

function makeTask(
  overrides: Partial<LogCleanupTaskResponse> = {},
): LogCleanupTaskResponse {
  return {
    taskId: "task-1",
    domain: "operation",
    status: "running",
    deleted: 0,
    truncated: false,
    conflicted: false,
    error: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

describe("LogCleanupStatus", () => {
  it("无任务时不渲染", () => {
    const { container } = render(
      <LogCleanupStatus task={null} active={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("执行中展示进度且不可关闭", () => {
    render(
      <LogCleanupStatus
        task={makeTask({ status: "running", deleted: 12 })}
        active
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "日志清理中：已清理 12 条",
    );
    expect(
      screen.queryByRole("button", { name: "关闭清理状态提示" }),
    ).not.toBeInTheDocument();
  });

  it("完成后展示提示并允许关闭", () => {
    const onDismiss = vi.fn();
    render(
      <LogCleanupStatus
        task={makeTask({
          status: "completed",
          deleted: 30,
          truncated: true,
          conflicted: true,
        })}
        active={false}
        onDismiss={onDismiss}
      />,
    );
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("日志清理完成：共清理 30 条");
    expect(status).toHaveTextContent("单轮处理上限");
    expect(status).toHaveTextContent("冲突");
    fireEvent.click(screen.getByRole("button", { name: "关闭清理状态提示" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("失败时以 alert 角色展示原因", () => {
    render(
      <LogCleanupStatus
        task={makeTask({ status: "failed", error: "数据库不可用" })}
        active={false}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "日志清理失败：数据库不可用",
    );
  });
});

/**
 * @file useLogCleanupTask 测试
 *
 * 覆盖：轮询直至完成、截断/冲突提示、失败提示、查询异常、卸载后停止轮询。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { itemAt } from "@test/array";
import { getLogCleanupTask } from "@/services/log";
import type { LogCleanupTaskResponse } from "@/types/api";
import {
  LOG_CLEANUP_POLL_INTERVAL_MS,
  useLogCleanupTask,
} from "../use-log-cleanup-task";

const { toastSuccess, toastWarning, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: {
    success: toastSuccess,
    warning: toastWarning,
    error: toastError,
  },
}));

vi.mock("@/services/log", () => ({
  getLogCleanupTask: vi.fn(),
}));

const mockGetLogCleanupTask = vi.mocked(getLogCleanupTask);

function makeTask(
  overrides: Partial<LogCleanupTaskResponse> = {},
): LogCleanupTaskResponse {
  return {
    taskId: "task-1",
    domain: "operation",
    status: "queued",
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

describe("useLogCleanupTask", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("应轮询排队、执行中状态直到完成并刷新列表", async () => {
    mockGetLogCleanupTask
      .mockResolvedValueOnce(makeTask({ status: "queued" }))
      .mockResolvedValueOnce(makeTask({ status: "running", deleted: 3 }))
      .mockResolvedValueOnce(makeTask({ status: "completed", deleted: 5 }));
    const onRefresh = vi.fn();

    const { result } = renderHook(() => useLogCleanupTask({ onRefresh }));
    act(() => {
      result.current.trackTask("task-1");
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.active).toBe(true);
    expect(result.current.task?.status).toBe("queued");
    expect(mockGetLogCleanupTask).toHaveBeenCalledWith("task-1");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOG_CLEANUP_POLL_INTERVAL_MS);
    });
    expect(result.current.active).toBe(true);
    expect(result.current.task?.status).toBe("running");
    expect(result.current.task?.deleted).toBe(3);
    expect(onRefresh).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOG_CLEANUP_POLL_INTERVAL_MS);
    });
    expect(result.current.active).toBe(false);
    expect(result.current.task?.status).toBe("completed");
    expect(result.current.task?.deleted).toBe(5);
    expect(toastSuccess).toHaveBeenCalledWith("日志清理完成，共清理 5 条");
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(mockGetLogCleanupTask).toHaveBeenCalledTimes(3);
  });

  it("截断或冲突的完成任务应给出警告提示", async () => {
    mockGetLogCleanupTask.mockResolvedValueOnce(
      makeTask({
        status: "completed",
        deleted: 1000,
        truncated: true,
        conflicted: true,
      }),
    );
    const onRefresh = vi.fn();

    const { result } = renderHook(() => useLogCleanupTask({ onRefresh }));
    act(() => {
      result.current.trackTask("task-1");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastWarning).toHaveBeenCalledTimes(1);
    const message = itemAt(toastWarning.mock.calls, 0)[0] as string;
    expect(message).toContain("共清理 1000 条");
    expect(message).toContain("单轮处理上限");
    expect(message).toContain("冲突");
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("任务失败时应提示错误且不刷新列表", async () => {
    mockGetLogCleanupTask.mockResolvedValueOnce(
      makeTask({ status: "failed", error: "归档写入失败" }),
    );
    const onRefresh = vi.fn();

    const { result } = renderHook(() => useLogCleanupTask({ onRefresh }));
    act(() => {
      result.current.trackTask("task-1");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.active).toBe(false);
    expect(toastError).toHaveBeenCalledWith("归档写入失败");
    expect(onRefresh).not.toHaveBeenCalled();
  });

  it("查询任务异常时应停止轮询并提示", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mockGetLogCleanupTask.mockRejectedValueOnce(new Error("网络异常"));
    const onRefresh = vi.fn();

    const { result } = renderHook(() => useLogCleanupTask({ onRefresh }));
    act(() => {
      result.current.trackTask("task-1");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.current.active).toBe(false);
    expect(toastError).toHaveBeenCalledWith("网络异常");
    expect(onRefresh).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOG_CLEANUP_POLL_INTERVAL_MS * 2);
    });
    expect(mockGetLogCleanupTask).toHaveBeenCalledTimes(1);
    consoleError.mockRestore();
  });

  it("卸载后应停止轮询", async () => {
    mockGetLogCleanupTask.mockResolvedValue(
      makeTask({ status: "running", deleted: 1 }),
    );
    const onRefresh = vi.fn();

    const { result, unmount } = renderHook(() =>
      useLogCleanupTask({ onRefresh }),
    );
    act(() => {
      result.current.trackTask("task-1");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(mockGetLogCleanupTask).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LOG_CLEANUP_POLL_INTERVAL_MS * 3);
    });
    expect(mockGetLogCleanupTask).toHaveBeenCalledTimes(1);
  });
});

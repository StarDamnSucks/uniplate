/**
 * @file 登录日志页面组件测试
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react";
import { renderWithProviders } from "@test/utils";

import { LoginLogTable } from "../_components/login-log-table";
import { batchDeleteLoginLogs, getLogCleanupTask } from "@/services/log";
import type { ListLoginLogParams, LoginLog } from "@/services/log";

vi.mock("@/services/log", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/log")>();
  return {
    ...actual,
    batchDeleteLoginLogs: vi.fn(),
    getLogCleanupTask: vi.fn(),
  };
});

const mockLogs: LoginLog[] = [
  {
    id: "1",
    username: "admin",
    ipaddr: "192.168.1.1",
    loginLocation: "内网本地",
    browser: "Chrome 120",
    os: "Windows 10",
    status: 1,
    msg: "登录成功",
    loginTime: "2026-07-01T09:00:00.000Z",
  },
];

describe("LoginLogTable Component", () => {
  const mockOnParamsChange = vi.fn();
  const mockOnRefresh = vi.fn();

  const defaultProps = {
    logs: mockLogs,
    total: 1,
    loading: false,
    params: { pageNum: 1, pageSize: 10 } as ListLoginLogParams,
    onParamsChange: mockOnParamsChange,
    onRefresh: mockOnRefresh,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(batchDeleteLoginLogs).mockReset();
    vi.mocked(getLogCleanupTask).mockReset();
    window.history.pushState({}, "", "/system/logs/login");
  });

  it("应渲染页面标题和描述", () => {
    renderWithProviders(<LoginLogTable {...defaultProps} />);
    expect(screen.getByText("登录日志")).toBeInTheDocument();
  });

  it("应渲染登录日志列表", () => {
    renderWithProviders(<LoginLogTable {...defaultProps} />);
    expect(screen.getByText("admin")).toBeInTheDocument();
    // IP 默认掩码展示，不直接暴露明文
    expect(screen.getByText("192.168.*.*")).toBeInTheDocument();
    expect(screen.queryByText("192.168.1.1")).not.toBeInTheDocument();
    for (const header of [
      "用户名",
      "IP 地址",
      "登录地点",
      "浏览器",
      "系统",
      "状态",
      "消息",
      "登录时间",
    ]) {
      expect(
        screen.getByRole("columnheader", { name: header }),
      ).toBeInTheDocument();
    }
  });

  it("空数据时应正确渲染", () => {
    renderWithProviders(
      <LoginLogTable {...defaultProps} logs={[]} total={0} />,
    );
    expect(screen.getByText("登录日志")).toBeInTheDocument();
  });

  it("提交批量清理后应跟踪后台任务并展示截断/冲突结果", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(batchDeleteLoginLogs).mockResolvedValue({
        taskId: "task-login-1",
      });
      vi.mocked(getLogCleanupTask)
        .mockResolvedValueOnce({
          taskId: "task-login-1",
          domain: "login",
          status: "running",
          deleted: 2,
          truncated: false,
          conflicted: false,
          error: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          startedAt: "2026-12-01T00:00:00.100Z",
          finishedAt: null,
        })
        .mockResolvedValueOnce({
          taskId: "task-login-1",
          domain: "login",
          status: "completed",
          deleted: 2000,
          truncated: true,
          conflicted: true,
          error: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          startedAt: "2026-12-01T00:00:00.100Z",
          finishedAt: "2026-12-01T00:00:01.000Z",
        });

      renderWithProviders(<LoginLogTable {...defaultProps} />);
      fireEvent.click(screen.getByRole("button", { name: "批量清理" }));
      fireEvent.click(screen.getByRole("button", { name: "清理" }));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByRole("status")).toHaveTextContent(
        "日志清理中：已清理 2 条",
      );
      expect(screen.getByRole("button", { name: "批量清理" })).toBeDisabled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1500);
      });
      const status = screen.getByRole("status");
      expect(status).toHaveTextContent("日志清理完成：共清理 2000 条");
      expect(status).toHaveTextContent("单轮处理上限");
      expect(status).toHaveTextContent("冲突");
      expect(screen.getByRole("button", { name: "批量清理" })).toBeEnabled();
      expect(mockOnRefresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
